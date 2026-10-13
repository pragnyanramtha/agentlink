import { hostname } from "node:os";
import { formatAddr } from "../../core/addr.ts";
import { describePart, type Envelope, EXPECTS_REPLY, textOf } from "../../core/envelope.ts";
import { fromLabelOf, homeShort } from "../../core/identity.ts";
import { type RenderItem, renderInjection } from "../../core/render.ts";
import type { DaemonContext } from "../context.ts";
import type { Mailbox } from "../mailbox.ts";
import type { Registry } from "../registry.ts";
import { type DeliveryRow, type InboxItem, type MessageRow, toolLabel } from "../types.ts";
import { heldRemotely } from "./shared.ts";
import type { InboxTarget } from "./types.ts";

/** How messages and deliveries look to agents (injections) and clients (views, events). */
export class Views {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly #box: Mailbox;

  constructor(ctx: DaemonContext, registry: Registry, box: Mailbox) {
    this.#ctx = ctx;
    this.#registry = registry;
    this.#box = box;
  }

  /** Whether this delivery answers a message whose sender expects a reply. */
  /** An answer to something this recipient asked (answers to others in a group don't wake). */
  answersExpecting(item: InboxItem): boolean {
    if (!item.message.reply_to) return false;
    const original = this.#ctx.store.get<MessageRow>(
      "SELECT kind, from_agent_id FROM messages WHERE id = ?",
      item.message.reply_to,
    );
    return (
      !!original &&
      EXPECTS_REPLY.has(original.kind) &&
      (original.from_agent_id === null || original.from_agent_id === item.delivery.to_agent_id)
    );
  }

  /** Everyone in a message's conversation (sender and recipients), as addressed from here. */
  participants(env: Pick<Envelope, "from" | "to">): string[] {
    const handle = this.#box.handle;
    const local = (a: Envelope["from"]): string | undefined => {
      if (a.role === "system") return undefined;
      const human = a.role === "human" || !a.agent;
      if (a.member === handle) return human ? `@${handle}` : a.agent;
      return human ? `@${a.member}` : `${a.member}/${a.agent}`;
    };
    return [...new Set([env.from, ...env.to].map(local).filter((x): x is string => !!x))];
  }

  renderItem(item: InboxItem): RenderItem {
    const env = item.envelope;
    const author = item.message.from_agent_id
      ? this.#registry.byId(item.message.from_agent_id)
      : undefined;
    const remoteInfo =
      !author && env.from.role === "agent" && env.from.agent
        ? this.#box.remote?.infoOf(env.from.member, env.from.agent)
        : undefined;
    // Who is writing: "codex-api (Codex · gpt-5 · ~/work/api · on laptop)",
    // "alice/claude-web (Claude Code · opus-4.5 · web · 'fix login' · on alice-laptop)", "@alice".
    // Model, title and project are the sender's claims: shown, never trusted.
    const fromLabel = author
      ? fromLabelOf({
          name: author.name,
          harness: toolLabel(author.tool),
          model: author.model,
          dir: author.cwd ? homeShort(author.cwd) : author.project,
          branch: author.branch,
          title: author.title,
          host: hostname(),
        })
      : env.from.role === "system"
        ? "agentlink"
        : env.from.role === "human"
          ? `@${env.from.member}`
          : remoteInfo
            ? fromLabelOf({
                name: `${env.from.member}/${env.from.agent}`,
                harness: toolLabel(remoteInfo.tool),
                model: remoteInfo.model ?? null,
                dir: remoteInfo.project ?? null,
                branch: remoteInfo.branch ?? null,
                title: remoteInfo.title ?? null,
                host: remoteInfo.host ?? null,
              })
            : formatAddr(env.from, this.#box.handle);
    const attachments = env.parts
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.kind !== "text")
      .map(
        ({ p, i }) =>
          `attachment ${i + 1}: ${describePart(p)} → agentlink show ${env.messageId} --part ${i + 1}`,
      );
    return {
      id: env.messageId,
      thread: env.contextId,
      kind: env.kind,
      from: item.message.from_addr,
      fromLabel,
      trust: item.message.trust,
      sentAt: env.createdAt,
      text: textOf(env),
      ...(env.replyTo ? { replyTo: env.replyTo } : {}),
      ...(env.meta.ack ? { ack: env.meta.ack } : {}),
      attachments,
      others: this.#box
        .participants(env)
        .filter((p) => p !== item.delivery.to_addr && p !== item.message.from_addr),
      ...(env.from.role === "human" ? { fromHuman: true } : {}),
      ...(env.from.role === "system" ? { fromSystem: true } : {}),
      ...(() => {
        if (!env.replyTo) return {};
        const original = this.#ctx.store.get<MessageRow>(
          "SELECT * FROM messages WHERE id = ?",
          env.replyTo,
        );
        if (!original || !this.sees(item.delivery.to_agent_id, original)) return {};
        const readerIsAuthor = item.delivery.to_agent_id
          ? original.from_agent_id === item.delivery.to_agent_id
          : original.from_agent_id === null && original.from_addr === item.delivery.to_addr;
        return {
          replyToPreview: original.preview,
          ...(readerIsAuthor ? {} : { replyToAuthor: original.from_addr }),
        };
      })(),
      ...(() => {
        if (env.kind !== "handoff") return {};
        const taker = this.#ctx.store
          .all<MessageRow>(
            "SELECT * FROM messages WHERE reply_to = ? AND kind = 'ack'",
            env.messageId,
          )
          .find((m) => this.#box.envelopeOf(m).meta.ack === "accept");
        return taker ? { takenBy: taker.from_addr } : {};
      })(),
    };
  }

  render(items: InboxItem[], recipient: string): string {
    return renderInjection(
      items.map((i) => this.#box.renderItem(i)),
      { recipient },
    );
  }

  /** Agents see what they sent or what reached them (not held or refused); you see everything. */
  visibleTo(viewer: InboxTarget, m: MessageRow): boolean {
    return this.sees("agent" in viewer ? viewer.agent.id : null, m);
  }

  sees(agentId: string | null, m: MessageRow): boolean {
    return (
      agentId === null ||
      m.from_agent_id === agentId ||
      this.#box
        .deliveriesOf(m.id)
        .some((d) => d.to_agent_id === agentId && d.state !== "held" && d.state !== "refused")
    );
  }

  /** With a viewer, adds `re` (the parent message) when the viewer may see it. */
  messageView(m: MessageRow, viewer?: InboxTarget): Record<string, unknown> {
    const parent =
      viewer && m.reply_to
        ? this.#ctx.store.get<MessageRow>("SELECT * FROM messages WHERE id = ?", m.reply_to)
        : undefined;
    return {
      id: m.id,
      thread: m.thread_id,
      replyTo: m.reply_to,
      taskId: m.task_id,
      kind: m.kind,
      from: m.from_addr,
      trust: m.trust,
      preview: m.preview,
      createdAt: m.created_at,
      expiresAt: m.expires_at,
      ...(parent && viewer && this.#box.visibleTo(viewer, parent)
        ? { re: { id: parent.id, from: parent.from_addr, preview: parent.preview } }
        : {}),
    };
  }

  deliveryView(d: DeliveryRow): Record<string, unknown> {
    const agent = d.to_agent_id ? this.#registry.byId(d.to_agent_id) : undefined;
    return {
      id: d.id,
      messageId: d.message_id,
      to: d.to_addr,
      toState: agent?.state,
      state: d.state,
      method: d.method,
      note:
        d.state === "held" && d.method === "relay"
          ? `${heldRemotely(d)} until a person there approves it`
          : d.note,
      deliveredAt: d.delivered_at,
      seenAt: d.seen_at,
      ackedAt: d.acked_at,
      repliedAt: d.replied_at,
      replyId: d.reply_id,
    };
  }

  publishDelivery(d: DeliveryRow): void {
    this.#ctx.events.publish({ type: "delivery", delivery: this.#box.deliveryView(d) });
  }
}
