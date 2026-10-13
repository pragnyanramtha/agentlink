import { EXPECTS_REPLY } from "../../core/envelope.ts";
import type { DaemonContext } from "../context.ts";
import type { DeliveryEngine } from "../delivery.ts";
import type { Mailbox } from "../mailbox.ts";
import type { AgentRow, DeliveryRow, MessageRow } from "../types.ts";
import { type RunRow, runRef } from "./runs.ts";

const MAX_REPLY = 8_000;

/** Posts the run's final text as the agent's reply to each ask it was given and didn't answer. */
export function postAnswer(
  o: { ctx: DaemonContext; mailbox: Mailbox; engine: DeliveryEngine | undefined },
  run: RunRow,
  agent: AgentRow,
  text: string,
): string | undefined {
  const body =
    text.length > MAX_REPLY
      ? `${text.slice(0, MAX_REPLY)}\n\n[cut at ${MAX_REPLY} characters; the full output: agentlink runs ${runRef(run.id)}]`
      : text;
  let first: string | undefined;
  for (const id of JSON.parse(run.deliveries ?? "[]") as number[]) {
    const d = o.ctx.store.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", id);
    const m = d
      ? o.ctx.store.get<MessageRow>("SELECT * FROM messages WHERE id = ?", d.message_id)
      : undefined;
    if (!d || !m || !EXPECTS_REPLY.has(m.kind) || m.kind === "handoff") continue;
    if (["replied", "acked", "refused", "expired"].includes(d.state)) continue; // it answered itself
    try {
      const res = o.mailbox.send(
        { kind: "agent", agent },
        { kind: "reply", replyTo: m.id, text: body },
      );
      o.engine?.onQueued(res.queued);
      first ??= String(res.message.id);
    } catch (error) {
      o.ctx.log.warn("headless reply not posted", {
        run: runRef(run.id),
        error: String(error),
      });
    }
  }
  return first;
}
