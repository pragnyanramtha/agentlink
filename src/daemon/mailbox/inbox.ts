import { type Envelope, type Kind, newEnvelope, preview } from "../../core/envelope.ts";
import { invalid, notFound } from "../../core/errors.ts";
import { echoKey, LIMITS } from "../../core/limits.ts";
import { type DaemonContext, iso } from "../context.ts";
import type { Mailbox } from "../mailbox.ts";
import type { Registry } from "../registry.ts";
import type { AgentRow, DeliveryRow, DeliveryState, InboxItem, MessageRow } from "../types.ts";
import type { History } from "./history.ts";
import { EXPECTING, heldRemotely, localHold, taken, targetClause, UNREAD } from "./shared.ts";
import type { InboxTarget } from "./types.ts";
import type { Views } from "./views.ts";
import type { Waiters } from "./waiters.ts";

/** Mail addressed to agents and the person here: reading, marking, approving, expiring. */
export class Inbox {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly #box: Mailbox;
  readonly #views: Views;
  readonly #waiters: Waiters;
  readonly #history: History;

  constructor(
    ctx: DaemonContext,
    registry: Registry,
    box: Mailbox,
    parts: { views: Views; waiters: Waiters; history: History },
  ) {
    this.#ctx = ctx;
    this.#registry = registry;
    this.#box = box;
    this.#views = parts.views;
    this.#waiters = parts.waiters;
    this.#history = parts.history;
  }

  inbox(target: InboxTarget, opts: { unreadOnly?: boolean; limit?: number } = {}): InboxItem[] {
    this.#box.expireSweep(); // never hand out mail past its TTL
    const [clause, param] = targetClause(target, this.#box.handle);
    const states = opts.unreadOnly ? UNREAD : null;
    const rows = this.#ctx.store.all<DeliveryRow>(
      `SELECT d.* FROM deliveries d
       WHERE ${clause} ${states ? `AND d.state IN (${states.map(() => "?").join(",")})` : "AND d.state NOT IN ('refused','held')"}
       ORDER BY d.id DESC LIMIT ?`,
      param,
      ...(states ?? []),
      opts.limit ?? 50,
    );
    return this.#items(rows.reverse());
  }

  /** Asks, requests and handoffs addressed to `target` that it has not answered yet, oldest first. */
  todo(target: InboxTarget): InboxItem[] {
    this.#box.expireSweep();
    const [clause, param] = targetClause(target, this.#box.handle);
    return this.#items(
      this.#ctx.store.all<DeliveryRow>(
        `SELECT d.* FROM deliveries d JOIN messages m ON m.id = d.message_id
         WHERE ${clause} AND m.kind IN ${EXPECTING}
           AND d.state IN ('queued','delivered','seen') AND NOT ${taken("m")} ORDER BY d.id LIMIT 100`,
        param,
      ),
    );
  }

  /** Unread mail and unanswered asks/requests/handoffs for `target` (as in inbox and todo). */
  counts(target: InboxTarget): { unread: number; todo: number } {
    this.#box.expireSweep();
    const [clause, param] = targetClause(target, this.#box.handle);
    const n = (sql: string) => this.#ctx.store.get<{ n: number }>(sql, param)?.n ?? 0;
    return {
      unread: n(
        `SELECT COUNT(*) AS n FROM deliveries d WHERE ${clause} AND d.state IN ('queued','delivered')`,
      ),
      todo: n(
        `SELECT COUNT(*) AS n FROM deliveries d JOIN messages m ON m.id = d.message_id
         WHERE ${clause} AND m.kind IN ${EXPECTING} AND d.state IN ('queued','delivered','seen')
           AND NOT ${taken("m")}`,
      ),
    };
  }

  #item(delivery: DeliveryRow): InboxItem {
    return this.#items([delivery])[0] as InboxItem;
  }

  /** Pairs deliveries with their messages, loading each message once. */
  #items(deliveries: DeliveryRow[]): InboxItem[] {
    if (deliveries.length === 0) return [];
    const ids = [...new Set(deliveries.map((d) => d.message_id))];
    const messages = new Map<string, { message: MessageRow; envelope: Envelope }>();
    for (let i = 0; i < ids.length; i += 500) {
      const batch = ids.slice(i, i + 500);
      const rows = this.#ctx.store.all<MessageRow>(
        `SELECT * FROM messages WHERE id IN (${batch.map(() => "?").join(",")})`,
        ...batch,
      );
      for (const m of rows) messages.set(m.id, { message: m, envelope: this.#box.envelopeOf(m) });
    }
    return deliveries.flatMap((delivery) => {
      const m = messages.get(delivery.message_id);
      return m ? [{ delivery, ...m }] : [];
    });
  }

  /** Queued deliveries for an agent, oldest first (not marked). */
  pending(agentId: string, filter?: (item: InboxItem) => boolean): InboxItem[] {
    const rows = this.#ctx.store.all<DeliveryRow>(
      "SELECT * FROM deliveries WHERE to_agent_id = ? AND state = 'queued' ORDER BY id",
      agentId,
    );
    const items = this.#items(rows);
    return filter ? items.filter(filter) : items;
  }

  /** Takes queued deliveries for injection and marks them seen. Nothing while paused/muted. */
  drain(agent: AgentRow, method: string, filter?: (item: InboxItem) => boolean): InboxItem[] {
    if (this.#box.paused || agent.muted) return [];
    this.#box.expireSweep();
    const items = this.#box.pending(agent.id, filter).slice(0, LIMITS.maxInboxBatch);
    this.#box.markSeen(
      items.map((i) => i.delivery.id),
      method,
    );
    return items;
  }

  markSeen(deliveryIds: number[], method: string, state: DeliveryState = "seen"): void {
    if (deliveryIds.length === 0) return;
    const stamp = iso(this.#ctx.now());
    this.#ctx.store.tx(() => {
      for (const id of deliveryIds) {
        this.#ctx.store.run(
          `UPDATE deliveries SET state = CASE WHEN state IN ('queued','delivered') THEN ? ELSE state END,
             method = COALESCE(method, ?), delivered_at = COALESCE(delivered_at, ?),
             seen_at = CASE WHEN ? = 'seen' THEN COALESCE(seen_at, ?) ELSE seen_at END
           WHERE id = ?`,
          state,
          method,
          stamp,
          state,
          stamp,
          id,
        );
      }
    });
    for (const id of deliveryIds) {
      const d = this.#ctx.store.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", id);
      if (d) this.#views.publishDelivery(d);
    }
  }

  /**
   * Puts handed-over deliveries back in the queue: a headless run ended before reading them
   * (`delivered`), or a hook's answer never reached the agent (`seen`).
   */
  requeue(deliveryIds: number[], from: "delivered" | "seen" = "delivered"): void {
    for (const id of deliveryIds) {
      const res = this.#ctx.store.run(
        "UPDATE deliveries SET state = 'queued', method = NULL, delivered_at = NULL, seen_at = CASE WHEN ? = 'seen' THEN NULL ELSE seen_at END WHERE id = ? AND state = ?",
        from,
        id,
        from,
      );
      const d = res.changes
        ? this.#ctx.store.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", id)
        : undefined;
      if (d) this.#views.publishDelivery(d);
    }
  }

  // ---------------------------------------------------------------- approvals

  /** Holds waiting for this machine's person (a teammate's "held" receipt is theirs to decide). */
  held(): InboxItem[] {
    return this.#items(
      this.#ctx.store.all<DeliveryRow>(
        `SELECT * FROM deliveries d WHERE state = 'held' AND ${localHold("d")} ORDER BY id`,
      ),
    );
  }

  decide(deliveryId: number, decision: "approve" | "deny", by: string): InboxItem {
    const d = this.#ctx.store.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", deliveryId);
    if (!d) throw notFound(`held delivery ${deliveryId}`);
    if (d.state === "held" && d.method === "relay") {
      throw invalid(
        `delivery ${deliveryId} is ${heldRemotely(d)}; only a person there can decide it`,
      );
    }
    if (d.state !== "held") throw invalid(`delivery ${deliveryId} is ${d.state}, not held`);
    this.#ctx.store.run(
      "UPDATE deliveries SET state = ?, decided_by = ?, note = ? WHERE id = ?",
      decision === "approve" ? "queued" : "refused",
      by,
      decision === "approve" ? `approved by ${by}` : `denied by ${by}`,
      deliveryId,
    );
    const updated = this.#ctx.store.get<DeliveryRow>(
      "SELECT * FROM deliveries WHERE id = ?",
      deliveryId,
    ) as DeliveryRow;
    this.#views.publishDelivery(updated);
    if (decision === "deny") {
      this.#waiters.checkFailed(updated.message_id);
      const message = this.#ctx.store.get<MessageRow>(
        "SELECT * FROM messages WHERE id = ?",
        updated.message_id,
      );
      const author = message?.from_agent_id
        ? this.#registry.byId(message.from_agent_id)
        : undefined;
      if (author && message) {
        this.#box.notify(
          author,
          `Your ${message.kind} ${message.id} to ${updated.to_addr} was not delivered: ${by} denied it.`,
        );
      }
    }
    return this.#item(updated);
  }

  // ---------------------------------------------------------------- expiry

  /** Expires undelivered mail past its TTL and tells local senders. Returns expired count. */
  expireSweep(): number {
    const stamp = iso(this.#ctx.now());
    const rows = this.#ctx.store.all<
      DeliveryRow & { from_agent_id: string | null; preview: string; kind: Kind }
    >(
      `SELECT d.*, m.from_agent_id, m.preview, m.kind FROM deliveries d JOIN messages m ON m.id = d.message_id
       WHERE d.state IN ('queued','held') AND m.expires_at < ?`,
      stamp,
    );
    for (const row of rows) {
      this.#ctx.store.run(
        "UPDATE deliveries SET state = 'expired', note = 'ttl' WHERE id = ?",
        row.id,
      );
      const sender = row.from_agent_id ? this.#registry.byId(row.from_agent_id) : undefined;
      if (sender) {
        this.#box.notify(
          sender,
          `Your ${row.kind} ${row.message_id} to ${row.to_addr} expired undelivered: "${row.preview}"`,
        );
      }
    }
    for (const id of new Set(rows.map((r) => r.message_id))) this.#waiters.checkFailed(id);
    return rows.length;
  }

  /** Queues a system notice (from "agentlink") for a local agent. */
  notify(agent: AgentRow, text: string): InboxItem {
    const envelope = newEnvelope({
      kind: "info",
      from: { member: "agentlink", role: "system" },
      to: [{ member: this.#box.handle, agent: agent.name, role: "agent" }],
      parts: [{ kind: "text", text }],
      now: this.#ctx.now(),
    });
    const stamp = iso(this.#ctx.now());
    const id = this.#ctx.store.tx(() => {
      this.#ctx.store.run(
        `INSERT INTO messages (id, thread_id, kind, from_addr, trust, envelope, preview, echo_key, created_at, expires_at)
         VALUES (?, ?, 'info', 'agentlink', 'local', ?, ?, ?, ?, ?)`,
        envelope.messageId,
        envelope.contextId,
        JSON.stringify(envelope),
        preview(text),
        echoKey(text),
        envelope.createdAt,
        envelope.meta.expiresAt,
      );
      const rowid = this.#ctx.store.run(
        "INSERT INTO deliveries (message_id, to_addr, to_agent_id, state, created_at) VALUES (?, ?, ?, 'queued', ?)",
        envelope.messageId,
        agent.name,
        agent.id,
        stamp,
      ).lastInsertRowid;
      this.#history.index(envelope.messageId);
      return rowid;
    });
    const delivery = this.#ctx.store.get<DeliveryRow>(
      "SELECT * FROM deliveries WHERE id = ?",
      id,
    ) as DeliveryRow;
    this.#views.publishDelivery(delivery);
    this.#waiters.notifyInbox(agent.id);
    return this.#item(delivery);
  }
}
