import type { AckValue, Kind } from "../../core/envelope.ts";
import type { PolicyAction, PolicyOverrides } from "../../core/policy.ts";
import type { DaemonContext } from "../context.ts";
import type { DeliveryRow, DeliveryState } from "../types.ts";
import type { InboxTarget } from "./types.ts";

export const EXPECTING = "('ask','request','handoff','review_request')";
/** Over deliveries: not a copy sent to a teammate (its holds are decided on their machine). */
export const localHold = (d: string) => `COALESCE(${d}.method, '') <> 'relay'`;
/** Over messages aliased `m`: a handoff someone took, so nobody else owes it an answer. */
export const taken = (m: string) => `(${m}.kind = 'handoff' AND EXISTS (SELECT 1 FROM messages tk
  WHERE tk.reply_to = ${m}.id AND tk.kind = 'ack' AND json_extract(tk.envelope, '$.meta.ack') = 'accept'))`;
export const heldRemotely = (d: Pick<DeliveryRow, "to_addr">): string =>
  `held on ${remoteHandleOf(d.to_addr) ?? d.to_addr}'s machine`;

export const UNREAD: DeliveryState[] = ["queued", "delivered"];

/** Delivery progress order; receipts never move a delivery backwards. */
export const RANK: Record<string, number> = {
  queued: 0,
  sent: 1,
  held: 2,
  delivered: 3,
  seen: 4,
  acked: 5,
  replied: 6,
  refused: 6,
  expired: 6,
  failed: 6,
};

export const remoteHandleOf = (fromAddr: string): string | undefined =>
  fromAddr.startsWith("@")
    ? fromAddr.slice(1)
    : fromAddr.includes("/")
      ? fromAddr.split("/")[0]
      : undefined;

/** Policy overrides for a trust class (user/local/teammate/external) or a teammate's handle. */
export function policyOverrides(ctx: DaemonContext, scope: string): PolicyOverrides {
  const rows = ctx.store.all<{ kind: Kind; action: PolicyAction }>(
    "SELECT kind, action FROM policy_overrides WHERE scope = ?",
    scope,
  );
  return Object.fromEntries(rows.map((r) => [r.kind, r.action]));
}

export function targetClause(target: InboxTarget, handle: string): [string, string] {
  return "agent" in target
    ? ["d.to_agent_id = ?", target.agent.id]
    : ["d.to_agent_id IS NULL AND d.to_addr = ?", `@${handle}`];
}

/** How an acknowledgement reads in receipts: "accepted: on it" / "declined: busy". */
export function ackNote(ack: AckValue | undefined, text: string): string | null {
  if (ack !== "accept" && ack !== "decline") return null;
  const note = text && text !== ack ? `: ${text.slice(0, 120)}` : "";
  return `${ack === "accept" ? "accepted" : "declined"}${note}`;
}
