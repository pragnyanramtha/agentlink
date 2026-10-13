import { textOf } from "../../core/envelope.ts";
import { AgentLinkError } from "../../core/errors.ts";
import type { Req, Services } from "../http.ts";
import type { InboxTarget } from "../mailbox.ts";
import type { AgentRow, InboxItem, MessageRow } from "../types.ts";

export type Views = ReturnType<typeof createViews>;

// The kill switch covers reads too: a paused agent sees no mail by any route until you resume.
export const PAUSED =
  "agentlink is paused: no messages are delivered until your user runs `agentlink resume`.";

export function createViews(s: Services) {
  const { ctx, mailbox } = s;

  const itemView = (item: InboxItem, who: InboxTarget) => ({
    delivery: mailbox.deliveryView(item.delivery),
    message: mailbox.messageView(item.message, who),
    text: textOf(item.envelope),
    attachments: mailbox.renderItem(item).attachments,
    ...(item.envelope.meta.ack ? { ack: item.envelope.meta.ack } : {}),
  });

  const replyView = (m: MessageRow, who: InboxTarget) => {
    const env = mailbox.envelopeOf(m);
    return {
      message: mailbox.messageView(m, who),
      text: textOf(env),
      ...(env.meta.ack ? { ack: env.meta.ack } : {}),
    };
  };

  // How this machine is addressed by teammates (its team handle), plus its host name.
  const selfHandle = () => mailbox.remote?.selfHandle ?? ctx.config.handle;

  const pausedFor = (req: Req): boolean => !!req.agent && mailbox.paused;
  const refusePaused = (req: Req): void => {
    if (pausedFor(req)) throw new AgentLinkError("paused", PAUSED, 423);
  };

  // Agents see only messages they sent or received (not held or refused); you see everything.
  const takesPart = (agent: AgentRow, message: MessageRow): boolean =>
    mailbox.visibleTo({ agent }, message);

  return { itemView, replyView, selfHandle, pausedFor, refusePaused, takesPart };
}
