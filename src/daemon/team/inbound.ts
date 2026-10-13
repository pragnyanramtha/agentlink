import type { DaemonContext } from "../context.ts";
import type { DeliveryEngine } from "../delivery.ts";
import type { Mailbox } from "../mailbox.ts";
import { isLive, type Registry } from "../registry.ts";
import type { RelayClient } from "../relay-client.ts";
import type { DeliveryRow } from "../types.ts";

export interface InboundDeps {
  ctx: DaemonContext;
  registry: Registry;
  mailbox: Mailbox;
  engine: DeliveryEngine;
  client: () => RelayClient | undefined;
}

/** A teammate's envelope or receipt: filed in the mailbox, and envelopes answered with receipts. */
export function handleInbound(
  deps: InboundDeps,
  msg: Parameters<NonNullable<RelayClient["onInbound"]>>[0],
): void {
  const { ctx, registry, mailbox, engine } = deps;
  if (msg.kind === "receipt") {
    mailbox.applyReceipt(msg.from.handle, msg);
    return;
  }
  const { queued, receipts, messageId } = mailbox.receiveRemote(msg.envelope, msg.from.handle);
  const notes = engine.onQueued(queued);
  if (!messageId) return;
  const me = deps.client()?.team.handle ?? ctx.config.handle;
  for (const { deliveryId, ...r } of receipts) {
    // "delivered" only if the agent is running here; otherwise it waits in our queue.
    const d = deliveryId
      ? ctx.store.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", deliveryId)
      : undefined;
    const agent = d?.to_agent_id ? registry.byId(d.to_agent_id) : undefined;
    const receipt =
      r.state === "delivered" && agent && !isLive(agent)
        ? {
            ...r,
            state: "sent",
            note: `on ${me}'s machine; ${agent.name} is offline, queued there`,
          }
        : r.state === "delivered" && deliveryId && notes.get(deliveryId)
          ? { ...r, note: notes.get(deliveryId) as string }
          : r;
    mailbox.remote?.receipt(msg.from.handle, { messageId, ...receipt });
  }
}

/** Our copy for `handle` will never reach its machine: its deliveries fail, authors are told. */
export function failRemote(
  ctx: DaemonContext,
  mailbox: Mailbox,
  messageId: string,
  handle: string,
  note: string,
): void {
  for (const d of ctx.store.all<{ to_addr: string }>(
    "SELECT to_addr FROM deliveries WHERE message_id = ? AND to_agent_id IS NULL AND (to_addr = ? OR to_addr LIKE ?) AND state IN ('queued', 'sent')",
    messageId,
    `@${handle}`,
    `${handle}/%`,
  ))
    mailbox.applyReceipt(
      handle,
      { messageId, to: d.to_addr, state: "failed", note },
      { local: true },
    );
}
