import { newEnvelope, preview, RemoteEnvelopeSchema, textOf } from "../../core/envelope.ts";
import { invalid } from "../../core/errors.ts";
import { echoKey } from "../../core/limits.ts";
import { decidePolicy } from "../../core/policy.ts";
import { safeField } from "../../core/sanitize.ts";
import { type DaemonContext, iso } from "../context.ts";
import type { Mailbox } from "../mailbox.ts";
import type { Registry } from "../registry.ts";
import type { AgentRow, DeliveryRow, DeliveryState, InboxItem, MessageRow } from "../types.ts";
import type { History } from "./history.ts";
import { ackNote, policyOverrides, RANK } from "./shared.ts";
import type { Views } from "./views.ts";
import type { Waiters } from "./waiters.ts";

/** Mail to and from teammates' machines: incoming envelopes, receipts and handoff races. */
export class Teammates {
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

  /**
   * Accepts a verified envelope from teammate `fromHandle` (the relay client checked the device
   * signature). Returns local deliveries to plan and "delivered/held/…" receipts to send back.
   */
  receiveRemote(
    raw: unknown,
    fromHandle: string,
  ): {
    queued: InboxItem[];
    receipts: { to: string; state: string; note?: string; deliveryId?: number }[];
    messageId?: string;
  } {
    const { store } = this.#ctx;
    const handle = this.#box.handle;
    const envelope = RemoteEnvelopeSchema.parse(raw);
    if (envelope.from.member !== fromHandle || envelope.from.role === "system") {
      throw invalid(
        `envelope claims to be from ${envelope.from.member}, but ${fromHandle} sent it`,
      );
    }
    if (store.get("SELECT 1 FROM messages WHERE id = ?", envelope.messageId)) {
      return { queued: [], receipts: [] }; // duplicate (relay retry)
    }
    const mine = envelope.to.filter((a) => a.member === handle);
    if (mine.length === 0) return { queued: [], receipts: [] };
    const text = textOf(envelope);
    const fromAddr =
      envelope.from.role === "agent" && envelope.from.agent
        ? `${envelope.from.member}/${envelope.from.agent}`
        : `@${envelope.from.member}`;
    const original = envelope.replyTo
      ? store.get<MessageRow>("SELECT * FROM messages WHERE id = ?", envelope.replyTo)
      : undefined;
    const answersWaiter =
      !!original &&
      ["reply", "review_result", "ack"].includes(envelope.kind) &&
      this.#box.hasReplyWaiter(original.id);
    const overrides = {
      ...policyOverrides(this.#ctx, "teammate"),
      ...policyOverrides(this.#ctx, fromHandle),
    };
    const stamp = iso(this.#ctx.now());
    const receipts: { to: string; state: string; note?: string; deliveryId?: number }[] = [];

    const ids = store.tx(() => {
      store.run(
        `INSERT INTO messages (id, thread_id, reply_to, task_id, kind, from_addr, from_agent_id, trust, envelope,
           preview, echo_key, wait, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, NULL, 'teammate', ?, ?, ?, ?, ?, ?)`,
        envelope.messageId,
        envelope.contextId,
        envelope.replyTo ?? null,
        envelope.taskId ?? null,
        envelope.kind,
        fromAddr,
        JSON.stringify(envelope),
        preview(text),
        echoKey(`${envelope.kind}:${text}`),
        envelope.meta.wait ? 1 : 0,
        envelope.createdAt,
        envelope.meta.expiresAt,
      );
      const out: number[] = [];
      for (const addr of mine) {
        const human = addr.role === "human" || !addr.agent;
        const agent = human ? undefined : this.#registry.resolveName(addr.agent as string)?.agent;
        const theirAddr = human ? `@${handle}` : `${handle}/${addr.agent}`;
        if (!human && !agent) {
          receipts.push({
            to: theirAddr,
            state: "failed",
            note: `no agent named ${addr.agent} on ${handle}'s machine`,
          });
          continue;
        }
        let state: DeliveryState;
        let method: string | null = null;
        let note: string | null = null;
        if (answersWaiter && agent && agent.id === original?.from_agent_id) {
          state = "seen";
          method = "longpoll";
        } else if (human) {
          state = "delivered";
        } else {
          const action = decidePolicy("teammate", envelope.kind, overrides);
          state = action === "deliver" ? "queued" : action === "hold" ? "held" : "refused";
          if (action !== "deliver") note = `policy: ${action}`;
        }
        const res = store.run(
          `INSERT INTO deliveries (message_id, to_addr, to_agent_id, state, method, note, created_at, delivered_at, seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          envelope.messageId,
          human ? `@${handle}` : (agent as AgentRow).name,
          agent?.id ?? null,
          state,
          method,
          note,
          stamp,
          state === "delivered" || state === "seen" ? stamp : null,
          state === "seen" ? stamp : null,
        );
        out.push(res.lastInsertRowid);
        receipts.push({
          to: theirAddr,
          state: state === "queued" ? "delivered" : state,
          ...(note ? { note } : {}),
          deliveryId: res.lastInsertRowid,
        });
      }
      this.#history.index(envelope.messageId);
      if (original) {
        const isAck = envelope.kind === "ack";
        store.run(
          `UPDATE deliveries SET state = ?, ${isAck ? "acked_at" : "replied_at"} = ?, reply_id = COALESCE(reply_id, ?),
             note = COALESCE(?, note)
           WHERE message_id = ? AND to_addr IN (SELECT value FROM json_each(?)) AND state NOT IN ('refused','expired','replied')`,
          isAck ? "acked" : "replied",
          stamp,
          envelope.messageId,
          isAck ? ackNote(envelope.meta.ack, text) : null,
          original.id,
          JSON.stringify(this.#remoteAddrs(fromAddr)),
        );
      }
      return out;
    });

    const message = store.get<MessageRow>(
      "SELECT * FROM messages WHERE id = ?",
      envelope.messageId,
    ) as MessageRow;
    const deliveries = ids.map(
      (id) => store.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", id) as DeliveryRow,
    );
    this.#ctx.events.publish({ type: "message", message: this.#box.messageView(message) });
    for (const d of deliveries) this.#views.publishDelivery(d);
    if (original) {
      for (const d of this.#box.deliveriesOf(original.id)) this.#views.publishDelivery(d);
      this.#waiters.resolveReplyWaiters(original.id, message);
      if (envelope.kind === "ack" && envelope.meta.ack === "accept")
        this.settleHandoff(original, message);
    }
    for (const d of deliveries) this.#waiters.notifyInbox(d.to_agent_id ?? "human");
    return {
      queued: deliveries
        .filter((d) => d.state === "queued")
        .map((d) => ({ delivery: d, message, envelope })),
      receipts,
      messageId: envelope.messageId,
    };
  }

  /** The relay accepted our copy for `handle`: queued (relay was offline) becomes sent. */
  markRelaySent(messageId: string, handle: string): void {
    const res = this.#ctx.store.run(
      `UPDATE deliveries SET state = 'sent', note = NULL
       WHERE message_id = ? AND state = 'queued' AND to_agent_id IS NULL AND (to_addr = ? OR to_addr LIKE ?)`,
      messageId,
      `@${handle}`,
      `${handle}/%`,
    );
    if (res.changes > 0)
      for (const d of this.#box.deliveriesOf(messageId)) this.#views.publishDelivery(d);
  }

  /**
   * The handoff's author settles races: when a second accept arrives, the late acceptor is told
   * who took it (the author's machine sees every accept).
   */
  settleHandoff(original: MessageRow, accept: MessageRow): void {
    if (original.kind !== "handoff") return;
    const accepts = this.#ctx.store
      .all<MessageRow>(
        "SELECT * FROM messages WHERE reply_to = ? AND kind = 'ack' ORDER BY created_at, id",
        original.id,
      )
      .filter((m) => this.#box.envelopeOf(m).meta.ack === "accept");
    const first = accepts[0];
    if (!first || first.id === accept.id) return;
    const text = `Automatic notice: ${first.from_addr} accepted this handoff before you (${original.id.slice(0, 12)} "${original.preview}"); it is theirs, so there is nothing for you to do.`;
    const late = accept.from_agent_id ? this.#registry.byId(accept.from_agent_id) : undefined;
    const remote = this.#box.remote;
    if (late) this.#box.notify(late, text);
    else if (accept.from_addr.includes("/") && remote) {
      const handle = accept.from_addr.split("/")[0] as string;
      const agent = accept.from_addr.split("/")[1] as string;
      const author = original.from_agent_id
        ? this.#registry.byId(original.from_agent_id)
        : undefined;
      const envelope = newEnvelope({
        kind: "info",
        from: author
          ? { member: this.#box.handle, agent: author.name, role: "agent" }
          : { member: this.#box.handle, role: "human" },
        to: [{ member: handle, agent, role: "agent" }],
        parts: [{ kind: "text", text }],
        contextId: original.thread_id,
        now: this.#ctx.now(),
      });
      remote.deliver(handle, envelope);
    }
  }

  /** A teammate's `handle/agent`, then the names that agent had before (from its presence). */
  #remoteAddrs(addr: string): string[] {
    const [handle, agent] = addr.split("/");
    if (!handle || !agent) return [addr];
    const aliases = this.#box.remote?.infoOf(handle, agent)?.aliases ?? [];
    return [addr, ...aliases.slice(0, 20).map((a) => `${handle}/${a}`)];
  }

  /**
   * A teammate's daemon reports progress on a message we sent it. Never moves backwards. With
   * `local`, the report comes from this machine (e.g. the relay refused it), not the teammate.
   */
  applyReceipt(
    fromHandle: string,
    receipt: { messageId: string; to: string; state: string; note?: string },
    opts: { local?: boolean } = {},
  ): boolean {
    if (receipt.to !== `@${fromHandle}` && !receipt.to.startsWith(`${fromHandle}/`)) return false;
    const d = this.#remoteAddrs(receipt.to)
      .map((to) =>
        this.#ctx.store.get<DeliveryRow>(
          "SELECT * FROM deliveries WHERE message_id = ? AND to_addr = ?",
          receipt.messageId,
          to,
        ),
      )
      .find((row) => !!row);
    if (!d) return false;
    const rank = RANK[receipt.state] ?? -1;
    const current = RANK[d.state] ?? 0;
    if (
      rank < current ||
      (rank === current && (receipt.state !== d.state || receipt.note === (d.note ?? undefined)))
    ) {
      return false;
    }
    const stamp = iso(this.#ctx.now());
    const column: Record<string, string> = {
      delivered: "delivered_at",
      held: "delivered_at",
      seen: "seen_at",
      acked: "acked_at",
      replied: "replied_at",
    };
    const col = column[receipt.state];
    this.#ctx.store.run(
      `UPDATE deliveries SET state = ?, note = ?${col ? `, ${col} = COALESCE(${col}, ?)` : ""} WHERE id = ?`,
      ...([receipt.state, receipt.note ?? null, ...(col ? [stamp] : []), d.id] as (
        | string
        | number
        | null
      )[]),
    );
    const updated = this.#ctx.store.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", d.id);
    if (updated) this.#views.publishDelivery(updated);
    this.#waiters.checkFailed(receipt.messageId);
    if (["refused", "failed", "expired"].includes(receipt.state)) {
      const message = this.#ctx.store.get<MessageRow>(
        "SELECT * FROM messages WHERE id = ?",
        receipt.messageId,
      );
      const author = message?.from_agent_id
        ? this.#registry.byId(message.from_agent_id)
        : undefined;
      if (author && message) {
        // The note is the teammate's text inside an agentlink notice: one quoted, attributed line.
        const note = safeField(receipt.note, 200)?.replace(/"/g, "'");
        const why = !note
          ? ""
          : opts.local
            ? ` (${note})`
            : ` (${fromHandle}'s machine says: "${note}")`;
        this.#box.notify(
          author,
          `Your ${message.kind} ${message.id.slice(0, 12)} to ${receipt.to} was not delivered: ${receipt.state}${why}.`,
        );
      }
    }
    return true;
  }
}
