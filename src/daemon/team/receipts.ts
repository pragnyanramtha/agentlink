import type { DaemonContext } from "../context.ts";
import { type Mailbox, type RemoteRouter, remoteHandleOf } from "../mailbox.ts";
import type { Registry } from "../registry.ts";
import type { RelayClient } from "../relay-client.ts";
import { type DeliveryRow, parseJson } from "../types.ts";

const RECEIPT_STATES = new Set([
  "seen",
  "acked",
  "replied",
  "refused",
  "held",
  "expired",
  "failed",
]);
/** Receipts held while off the team (or for a teammate off the roster), and for how long. */
const HELD_MAX = 1_000;
const HELD_MS = 24 * 3600_000;
export type Receipt = Parameters<RemoteRouter["receipt"]>[1];
const RANK: Record<string, number> = {
  held: 2,
  delivered: 3,
  seen: 4,
  acked: 5,
  replied: 6,
  refused: 6,
  expired: 6,
  failed: 6,
};

/** Receipts this machine owes teammates, including the ones held until they can be sent. */
export class Receipts {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly #mailbox: Mailbox;
  readonly #client: () => RelayClient | undefined;
  readonly #sentReceipts = new Map<number, string>();
  /** The team this machine last left (receipts wait for a re-join); survives restarts. */
  #left: string | undefined;

  constructor(
    ctx: DaemonContext,
    registry: Registry,
    mailbox: Mailbox,
    client: () => RelayClient | undefined,
  ) {
    this.#ctx = ctx;
    this.#registry = registry;
    this.#mailbox = mailbox;
    this.#client = client;
    this.#left = ctx.store.getMeta("left_team");
  }

  /** Receipts wait (in the outbox and held) in case this machine re-joins `teamId`. */
  leftTeam(teamId: string): void {
    this.#left = teamId;
    this.#ctx.store.setMeta("left_team", teamId);
  }

  /** Tells a teammate how its message is doing here (seen, replied, …). */
  maybeReceipt(deliveryId: number): void {
    const client = this.#client();
    if ((!client && !this.#left) || !Number.isFinite(deliveryId)) return;
    const d = this.#ctx.store.get<
      DeliveryRow & { m_trust: string; m_from: string; m_envelope: string }
    >(
      "SELECT d.*, m.trust AS m_trust, m.from_addr AS m_from, m.envelope AS m_envelope FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE d.id = ?",
      deliveryId,
    );
    if (d?.m_trust !== "teammate") return;
    if (!client) {
      // This machine is off the team (e.g. re-joining): reported once it is back. The hold
      // is on disk, so a restart loses neither the receipt nor which team it is for.
      if (this.#left) this.#hold(deliveryId);
      return;
    }
    // A message released from hold (approved) is reported as delivered.
    const state = d.state === "queued" && d.decided_by ? "delivered" : d.state;
    const last = this.#sentReceipts.get(deliveryId);
    if (state === "delivered" ? last !== "held" : !RECEIPT_STATES.has(state)) return;
    if (last && (RANK[last] ?? 0) >= (RANK[state] ?? 0)) return;
    const handle = remoteHandleOf(d.m_from);
    if (!handle) return;
    // Most recently reported last; the oldest is forgotten beyond 5000 (at worst a repeat receipt).
    this.#sentReceipts.delete(deliveryId);
    this.#sentReceipts.set(deliveryId, state);
    if (this.#sentReceipts.size > 5_000)
      this.#sentReceipts.delete(this.#sentReceipts.keys().next().value as number);
    const me = client.team.handle;
    const to = d.to_addr.startsWith("@") ? `@${me}` : `${me}/${this.#addressedAs(d, me)}`;
    this.#mailbox.remote?.receipt(handle, {
      messageId: d.message_id,
      to,
      state,
      ...(state === "delivered" ? { note: `approved by ${me}` } : {}),
    });
  }

  /** Holds `deliveryId`'s receipt for a re-join of the team this machine left. */
  #hold(deliveryId: number): void {
    this.#pruneHeld();
    this.#ctx.store.run(
      "INSERT OR REPLACE INTO held_receipts (delivery_id, team_id, at) VALUES (?, ?, ?)",
      deliveryId,
      this.#left as string,
      new Date().toISOString(),
    );
  }

  /** A receipt for a teammate missing from the roster is held on disk until it is back. */
  park(handle: string, r: Receipt): void {
    const teamId = this.#client()?.team.teamId ?? this.#left;
    if (!teamId) return;
    this.#pruneHeld();
    this.#ctx.store.run(
      "INSERT INTO held_receipts (team_id, handle, receipt, at) VALUES (?, ?, ?, ?)",
      teamId,
      handle,
      JSON.stringify(r),
      new Date().toISOString(),
    );
  }

  #pruneHeld(): void {
    this.#ctx.store.run(
      "DELETE FROM held_receipts WHERE at < ?",
      new Date(Date.now() - HELD_MS).toISOString(),
    );
    this.#ctx.store.run(
      `DELETE FROM held_receipts WHERE id IN
         (SELECT id FROM held_receipts ORDER BY id DESC LIMIT -1 OFFSET ?)`,
      HELD_MAX,
    );
  }

  unpark(client: RelayClient): void {
    if (client !== this.#client()) return;
    const teamId = client.team.teamId;
    for (const row of this.#ctx.store.all<{ id: number; delivery_id: number }>(
      "SELECT id, delivery_id FROM held_receipts WHERE team_id = ? AND delivery_id IS NOT NULL",
      teamId,
    )) {
      this.#ctx.store.run("DELETE FROM held_receipts WHERE id = ?", row.id);
      this.maybeReceipt(row.delivery_id);
    }
    const here = new Set(client.handles());
    let expired = 0;
    for (const row of this.#ctx.store.all<{
      id: number;
      handle: string;
      receipt: string;
      at: string;
    }>(
      "SELECT id, handle, receipt, at FROM held_receipts WHERE team_id = ? AND handle IS NOT NULL ORDER BY id",
      teamId,
    )) {
      const stale = Date.now() - Date.parse(row.at) > HELD_MS;
      if (stale) expired++;
      if (
        stale ||
        (here.has(row.handle) &&
          client.sendTo(row.handle, {
            kind: "receipt",
            ...(JSON.parse(row.receipt) as Receipt),
          }) > 0)
      )
        this.#ctx.store.run("DELETE FROM held_receipts WHERE id = ?", row.id);
    }
    if (expired)
      this.#ctx.log.info("dropped receipts for teammates that did not come back", { expired });
    if (teamId === this.#left) {
      // Back on the team these receipts waited for: nothing is owed to it anymore.
      this.#left = undefined;
      this.#ctx.store.setMeta("left_team", undefined);
    }
  }

  /** The name the sender used for this delivery's agent (filed under its new name if renamed). */
  #addressedAs(d: DeliveryRow & { m_envelope: string }, me: string): string {
    const to = parseJson<{ to?: { member?: string; agent?: string }[] }>(d.m_envelope, {}).to;
    const names = (Array.isArray(to) ? to : []).flatMap((a) =>
      a?.member === me && typeof a.agent === "string" ? [a.agent] : [],
    );
    return (
      names.find((n) => n === d.to_addr) ??
      names.find((n) => this.#registry.resolveName(n)?.agent.id === d.to_agent_id) ??
      (names.length === 1 ? names[0] : undefined) ??
      d.to_addr
    );
  }

  /** Receipts left from a team this machine left are dropped unless it re-joins that team. */
  leftovers(teamId: string): void {
    if (teamId === this.#left) return;
    this.#ctx.store.run("DELETE FROM outbox");
    this.#ctx.store.run("DELETE FROM sent_frames");
    this.#ctx.store.run("DELETE FROM held_receipts");
    this.#left = undefined;
    this.#ctx.store.setMeta("left_team", undefined);
  }
}
