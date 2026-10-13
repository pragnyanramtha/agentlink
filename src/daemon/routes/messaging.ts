import { z } from "zod";
import { AckSchema, KindSchema, PartSchema, textOf } from "../../core/envelope.ts";
import { invalid } from "../../core/errors.ts";
import { type Route, requireHuman, type Services, sender, viewer } from "../http.ts";
import { isLive } from "../registry.ts";
import type { AgentRow } from "../types.ts";
import { PAUSED, type Views } from "./shared.ts";

const SendSchema = z.object({
  to: z.array(z.string()).optional(),
  kind: KindSchema.default("info"),
  text: z.string().optional(),
  parts: z.array(PartSchema).optional(),
  replyTo: z.string().optional(),
  thread: z.string().optional(),
  taskId: z.string().optional(),
  waitMs: z
    .number()
    .int()
    .min(0)
    .max(30 * 60_000)
    .optional(),
  ttlMs: z.number().int().positive().optional(),
  ack: AckSchema.optional(),
  force: z.boolean().optional(),
  replyAll: z.boolean().optional(),
});

export function messagingRoutes(route: Route, s: Services, v: Views): void {
  const { ctx, registry, mailbox, engine } = s;
  const { itemView, replyView, pausedFor, refusePaused, takesPart } = v;

  route("POST", "/v1/messages", async (req) => {
    const input = SendSchema.parse(req.body);
    const result = mailbox.send(sender(req), {
      kind: input.kind,
      ...(input.to ? { to: input.to } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.parts ? { parts: input.parts } : {}),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      ...(input.thread ? { thread: input.thread } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.ttlMs ? { ttlMs: input.ttlMs } : {}),
      ...(input.ack ? { ack: input.ack } : {}),
      ...(input.force ? { force: true } : {}),
      ...(input.replyAll ? { replyAll: true } : {}),
      wait: !!input.waitMs,
    });
    const notes = engine.onQueued(result.queued);
    const deliveries = result.deliveries.map((d) => ({
      ...d,
      note:
        notes.get(d.id as number) ??
        (d.state === "seen" && d.method === "longpoll"
          ? `delivered (${d.to} was waiting for this answer)`
          : d.state === "held"
            ? "held until a person on that machine approves it (agentlink approvals)"
            : d.state === "refused"
              ? "refused by policy"
              : d.state === "delivered" && String(d.to).startsWith("@")
                ? `stored for ${d.to} (they read it with: agentlink inbox)`
                : String(d.state)),
    }));
    let reply: ReturnType<typeof replyView> | undefined;
    let failed: { to: string; state: string; note: string | null }[] | undefined;
    let timedOut = false;
    const reachable = result.deliveries.some((d) =>
      ["queued", "sent", "delivered", "seen"].includes(String(d.state)),
    );
    let replies: ReturnType<typeof replyView>[] | undefined;
    const offline = result.deliveries
      .filter((d) => ["queued", "sent"].includes(String(d.state)))
      .every((d) => {
        const to = String(d.to);
        if (to.includes("/") || to.startsWith("@")) {
          const [handle, agent] = to.startsWith("@")
            ? [to.slice(1), undefined]
            : (to.split("/") as [string, string]);
          if (handle === mailbox.handle || !mailbox.remote) return false;
          // A teammate's agent is reachable only while its session runs, not just its daemon.
          return agent
            ? !mailbox.remote.agentOnline(handle, agent)
            : !mailbox.remote.online(handle);
        }
        const agent = registry.byName(to);
        // An offline agent being woken headlessly can still answer.
        const run = agent ? s.headless.activeFor(agent.id) : undefined;
        return !!agent && !isLive(agent) && (!run || run.state === "held");
      });
    let offlineNote: string | undefined;
    if (input.waitMs && reachable && mailbox.paused) {
      timedOut = true; // nothing is delivered while paused, so there is nothing to wait for
    } else if (input.waitMs && reachable && offline && result.deliveries.length > 0) {
      timedOut = true;
      const remoteOnly = result.deliveries.every((d) => String(d.to).includes("/"));
      offlineNote =
        remoteOnly && mailbox.remote && !mailbox.remote.connected() ? "relay" : "offline";
    } else if (input.waitMs && reachable) {
      const expected = result.deliveries.filter((d) =>
        ["queued", "sent", "delivered", "seen"].includes(String(d.state)),
      ).length;
      const outcome = await mailbox.waitForReplies(
        String(result.message.id),
        expected,
        input.waitMs,
        req.signal,
      );
      if (outcome.replies.length) {
        replies = outcome.replies.map((m) => replyView(m, viewer(req)));
        reply = replies[0];
      }
      if (outcome.failed.length && !outcome.replies.length) {
        failed = outcome.failed.map((d) => ({ to: d.to_addr, state: d.state, note: d.note }));
      }
      timedOut = outcome.timedOut;
    } else if (input.waitMs) {
      failed = result.deliveries.map((d) => ({
        to: String(d.to),
        state: String(d.state),
        note: typeof d.note === "string" ? d.note : null,
      }));
    }
    return {
      message: result.message,
      deliveries,
      ...(reply ? { reply } : {}),
      ...(replies && replies.length > 1 ? { replies } : {}),
      ...(failed ? { failed } : {}),
      ...(mailbox.paused ? { paused: true } : {}),
      ...(offlineNote
        ? { offline: true, ...(offlineNote === "relay" ? { relayDown: true } : {}) }
        : {}),
      waited: !!input.waitMs,
      timedOut,
      asHuman: !req.agent,
      // A plain reply in a group reaches only the sender; say so (feedback: this surprised agents).
      ...(input.kind === "reply" && input.replyTo && !input.replyAll
        ? (() => {
            const others = mailbox.participants(
              mailbox.envelopeOf(mailbox.resolveMessage(input.replyTo)),
            ).length;
            return others > 2 ? { groupHint: true } : {};
          })()
        : {}),
    };
  });

  route("GET", "/v1/todo", (req) => {
    if (pausedFor(req)) return { items: [], paused: true };
    const target = req.agent ? { agent: req.agent } : ({ human: true } as const);
    return { items: mailbox.todo(target).map((i) => itemView(i, target)) };
  });

  route("GET", "/v1/inbox", async (req) => {
    if (req.agent?.muted) {
      const text = `agentlink: ${req.agent.name} is muted; messages wait until your user runs \`agentlink unmute ${req.agent.name}\`.`;
      return req.query.get("format") === "inject"
        ? { count: 0, text, muted: true }
        : { items: [], muted: true };
    }
    if (pausedFor(req)) {
      return req.query.get("format") === "inject"
        ? { count: 0, text: PAUSED, paused: true }
        : { items: [], paused: true };
    }
    const target = req.agent ? { agent: req.agent } : ({ human: true } as const);
    const unreadOnly = req.query.get("all") !== "1";
    const limit = Math.min(Number(req.query.get("limit") ?? 20) || 20, 200);
    const waitMs = Math.min(Number(req.query.get("waitMs") ?? 0) || 0, 30 * 60_000);
    let items = mailbox.inbox(target, { unreadOnly, limit });
    if (items.length === 0 && waitMs > 0) {
      await mailbox.waitForInbox(target, waitMs, req.signal);
      items = mailbox.inbox(target, { unreadOnly, limit });
    }
    if (req.query.get("peek") !== "1") {
      mailbox.markSeen(
        items
          .filter((i) => ["queued", "delivered"].includes(i.delivery.state))
          .map((i) => i.delivery.id),
        "cli",
      );
    }
    if (req.query.get("format") === "inject") {
      return {
        count: items.length,
        text: mailbox.render(items, req.agent?.name ?? `@${ctx.config.handle}`),
      };
    }
    return { items: items.map((i) => itemView(i, target)) };
  });

  route("GET", "/v1/messages/:id", (req) => {
    refusePaused(req);
    const message = mailbox.resolveMessage(req.params.id as string, viewer(req));
    const envelope = mailbox.envelopeOf(message);
    const deliveries = mailbox.deliveriesOf(message.id);
    const mine = deliveries.filter((d) =>
      req.agent
        ? d.to_agent_id === req.agent.id
        : d.to_agent_id === null && d.to_addr === `@${ctx.config.handle}`,
    );
    if (req.query.get("peek") !== "1") {
      mailbox.markSeen(
        mine.filter((d) => ["queued", "delivered"].includes(d.state)).map((d) => d.id),
        "cli",
      );
    }
    const part = req.query.get("part");
    if (part) {
      const index = Number(part) - 1;
      const p = envelope.parts[index];
      if (!p) throw invalid(`message has ${envelope.parts.length} part(s)`);
      return { message: mailbox.messageView(message, viewer(req)), part: p };
    }
    return {
      message: mailbox.messageView(message, viewer(req)),
      text: textOf(envelope),
      attachments: mailbox.renderItem({
        delivery: deliveries[0] ?? (mine[0] as never),
        message,
        envelope,
      }).attachments,
      deliveries: deliveries.map((d) => mailbox.deliveryView(d)),
      ...(req.query.get("raw") === "1" ? { envelope } : {}),
    };
  });

  route("POST", "/v1/messages/:id/ack", (req) => {
    const body = z
      .object({ ack: AckSchema.default("processed"), note: z.string().optional() })
      .parse(req.body);
    const result = mailbox.send(sender(req), {
      kind: "ack",
      replyTo: req.params.id as string,
      text: body.note?.trim() || body.ack,
      ack: body.ack,
    });
    engine.onQueued(result.queued);
    return { message: result.message, deliveries: result.deliveries };
  });

  route("GET", "/v1/threads/:id", (req) => {
    refusePaused(req);
    const thread = mailbox.resolveThread(req.params.id as string, viewer(req));
    const all = mailbox.thread(thread);
    const visible = req.agent
      ? all.filter(({ message }) => takesPart(req.agent as AgentRow, message))
      : all;
    return {
      thread,
      ...mailbox.threadStatus(thread, viewer(req)),
      messages: visible.map(({ message, deliveries }) => ({
        message: mailbox.messageView(message, viewer(req)),
        text: textOf(mailbox.envelopeOf(message)),
        deliveries: deliveries.map((d) => mailbox.deliveryView(d)),
      })),
    };
  });

  route("POST", "/v1/threads/:id/allow", (req) => {
    requireHuman(req);
    const body = z.object({ extra: z.number().int().min(1).max(100) }).parse(req.body);
    mailbox.allowThread(req.params.id as string, body.extra);
    return { ok: true };
  });
}
