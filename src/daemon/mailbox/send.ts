import {
  type AckValue,
  type Kind,
  newEnvelope,
  type Part,
  preview,
  textOf,
} from "../../core/envelope.ts";
import { AgentLinkError, invalid, limited } from "../../core/errors.ts";
import { partsHaveInvite } from "../../core/invite-code.ts";
import { echoKey, LIMITS } from "../../core/limits.ts";
import { decidePolicy, type Trust } from "../../core/policy.ts";
import { scanParts } from "../../core/redact.ts";
import { type DaemonContext, iso } from "../context.ts";
import type { Mailbox } from "../mailbox.ts";
import type { DeliveryRow, DeliveryState, MessageRow, Sender } from "../types.ts";
import type { History } from "./history.ts";
import type { Recipients } from "./recipients.ts";
import { ackNote, policyOverrides } from "./shared.ts";
import type { Teammates } from "./teammates.ts";
import type { InboxTarget, Recipient, SendInput, SendResult } from "./types.ts";
import type { Views } from "./views.ts";
import type { Waiters } from "./waiters.ts";

/** Sending: who may answer what, flood guards, and storing and routing a new message. */
export class Outbox {
  readonly #ctx: DaemonContext;
  readonly #box: Mailbox;
  readonly #recipients: Recipients;
  readonly #views: Views;
  readonly #waiters: Waiters;
  readonly #history: History;
  readonly #teammates: Teammates;

  constructor(
    ctx: DaemonContext,
    box: Mailbox,
    parts: {
      recipients: Recipients;
      views: Views;
      waiters: Waiters;
      history: History;
      teammates: Teammates;
    },
  ) {
    this.#ctx = ctx;
    this.#box = box;
    this.#recipients = parts.recipients;
    this.#views = parts.views;
    this.#waiters = parts.waiters;
    this.#history = parts.history;
    this.#teammates = parts.teammates;
  }

  /** Only a recipient answers a message, and a handoff gets one final accept/decline. */
  #isAuthor(sender: Sender, original: MessageRow): boolean {
    return sender.kind === "agent"
      ? original.from_agent_id === sender.agent.id
      : original.from_agent_id === null && original.from_addr === `@${this.#box.handle}`;
  }

  /**
   * Only a recipient answers a message (its author may follow up), a handoff gets one final
   * accept/decline, and in a group the first accept takes it.
   */
  #checkAnswerer(sender: Sender, original: MessageRow, ack?: AckValue): void {
    const handle = this.#box.handle;
    const deliveries = this.#box.deliveriesOf(original.id);
    const mine = deliveries.find((d) =>
      sender.kind === "agent"
        ? d.to_agent_id === sender.agent.id
        : d.to_agent_id === null && d.to_addr === `@${handle}`,
    );
    if (!mine && !(this.#isAuthor(sender, original) && !ack)) {
      throw new AgentLinkError(
        "forbidden",
        `only a recipient of ${original.id} can answer it (it went to ${
          deliveries.map((d) => d.to_addr).join(", ") || "nobody here"
        })`,
        403,
      );
    }
    if (ack !== "accept" && ack !== "decline") return;
    if (original.kind !== "handoff") {
      throw invalid(
        `only a handoff can be accepted or declined; ${original.id} is ${original.kind === "ask" ? "an" : "a"} ${original.kind} (answer it with agentlink reply, or confirm with agentlink ack ${original.id})`,
      );
    }
    const decisions = this.#ctx.store
      .all<MessageRow>("SELECT * FROM messages WHERE reply_to = ? AND kind = 'ack'", original.id)
      .map((m) => ({ m, ack: this.#box.envelopeOf(m).meta.ack }))
      .filter((d) => d.ack === "accept" || d.ack === "decline");
    const own = decisions.find(({ m }) =>
      sender.kind === "agent"
        ? m.from_agent_id === sender.agent.id
        : m.from_agent_id === null && m.from_addr === `@${handle}`,
    );
    if (own)
      throw invalid(`you already ${own.ack === "accept" ? "accepted" : "declined"} ${original.id}`);
    const taken = decisions.find((d) => d.ack === "accept");
    if (ack === "accept" && taken) {
      throw invalid(`${taken.m.from_addr} already accepted this handoff (${original.id})`);
    }
  }

  #checkGuards(
    sender: Sender,
    recipients: Recipient[],
    thread: string | undefined,
    original: MessageRow | undefined,
    key: string,
    hops: number,
  ): void {
    if (hops > LIMITS.maxHops) throw invalid(`too many forwarding hops (max ${LIMITS.maxHops})`);
    // Applies to every sender, humans included: a full inbox means "wait until they catch up".
    for (const r of recipients) {
      if (r.remote) continue;
      const unread = this.#ctx.store.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM deliveries WHERE ${r.agent ? "to_agent_id = ?" : "to_agent_id IS NULL AND to_addr = ?"} AND state IN ('queued','delivered','held')`,
        r.agent ? r.agent.id : r.toAddr,
      )?.n;
      if ((unread ?? 0) >= LIMITS.maxUnreadPerRecipient) {
        throw limited(
          "inbox_full",
          `${r.toAddr} has ${unread} unread messages; wait until it catches up`,
        );
      }
    }
    if (sender.kind !== "agent") return; // humans are never throttled
    const { store } = this.#ctx;
    // Group conversations get proportionally more room than two agents ping-ponging.
    const extraPeople = original
      ? Math.max(0, this.#box.participants(this.#box.envelopeOf(original)).length - 2)
      : 0;
    // `agentlink thread <id> --allow N` (by a human) raises both the thread cap and reply depth.
    const allowance = thread
      ? (store.get<{ extra_allowance: number }>(
          "SELECT extra_allowance FROM thread_state WHERE thread_id = ?",
          thread,
        )?.extra_allowance ?? 0)
      : 0;
    if (thread) {
      const count = store.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?",
        thread,
      )?.n;
      if ((count ?? 0) >= LIMITS.threadMaxMessages + allowance + 10 * extraPeople) {
        throw limited(
          "thread_cap",
          `thread ${thread} reached ${LIMITS.threadMaxMessages + allowance} messages and is paused; ask your user to continue it (agentlink thread ${thread} --allow 10)`,
        );
      }
      const recent = store.all<{ echo_key: string }>(
        "SELECT echo_key FROM messages WHERE thread_id = ? ORDER BY created_at DESC LIMIT ?",
        thread,
        LIMITS.echoWindow,
      );
      if (recent.some((r) => r.echo_key === key)) {
        throw limited("echo", "this message repeats one already in the thread (echo guard)");
      }
    }
    if (original) {
      const depth = store.get<{ d: number }>(
        `WITH RECURSIVE chain(id, reply_to, depth) AS (
           SELECT id, reply_to, 1 FROM messages WHERE id = ?
           UNION ALL SELECT m.id, m.reply_to, c.depth + 1 FROM messages m JOIN chain c ON m.id = c.reply_to WHERE c.depth < 64
         ) SELECT MAX(depth) AS d FROM chain`,
        original.id,
      )?.d;
      if ((depth ?? 0) >= LIMITS.replyMaxDepth + allowance + 4 * extraPeople) {
        throw limited(
          "reply_depth",
          `reply chain is ${depth} deep (max ${LIMITS.replyMaxDepth + allowance + 4 * extraPeople}); summarise and start a new thread, or ask your user to allow more on this machine (agentlink thread ${original.thread_id} --allow 10)`,
        );
      }
    }
    const since = iso(new Date(this.#ctx.now().getTime() - LIMITS.pairRateWindowMs));
    for (const r of recipients) {
      if (!r.agent && !r.remote) continue;
      const n = store.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM messages m JOIN deliveries d ON d.message_id = m.id
         WHERE m.from_agent_id = ? AND ${r.agent ? "d.to_agent_id = ?" : "d.to_addr = ?"} AND m.created_at > ?`,
        sender.agent.id,
        r.agent ? r.agent.id : r.toAddr,
        since,
      )?.n;
      if ((n ?? 0) >= LIMITS.pairRateMax) {
        throw limited(
          "rate_limited",
          `rate limit: ${LIMITS.pairRateMax} messages per ${LIMITS.pairRateWindowMs / 60_000} min to ${r.toAddr}`,
        );
      }
    }
  }

  send(sender: Sender, input: SendInput): SendResult {
    const { store } = this.#ctx;
    const box = this.#box;
    const parts: Part[] =
      input.parts ?? (input.text !== undefined ? [{ kind: "text", text: input.text }] : []);
    const text = textOf({ parts });
    if (parts.length === 0 || (parts.every((p) => p.kind === "text") && !text.trim())) {
      throw invalid("message is empty");
    }
    if (Buffer.byteLength(text) > LIMITS.maxTextBytes) {
      throw invalid(`message too large (max ${LIMITS.maxTextBytes} bytes); attach a file instead`);
    }
    // An agent can only answer or continue conversations it takes part in; others don't exist.
    const self: InboxTarget = sender.kind === "agent" ? { agent: sender.agent } : { human: true };
    const original = input.replyTo ? box.resolveMessage(input.replyTo, self) : undefined;
    if (!original && ["reply", "ack", "review_result"].includes(input.kind)) {
      throw invalid(`a ${input.kind} must answer a message (replyTo)`);
    }
    if (original && ["reply", "ack", "review_result"].includes(input.kind)) {
      this.#checkAnswerer(sender, original, input.ack);
    }
    let to = input.to ?? [];
    const groupDecision =
      !!original &&
      original.kind === "handoff" &&
      input.kind === "ack" &&
      input.ack === "accept" &&
      box.participants(box.envelopeOf(original)).length > 2;
    const authorFollowUp = !!original && !input.to?.length && this.#isAuthor(sender, original);
    // Seen in practice: an agent "clearing" an FYI with reply --all "processed" pings everyone.
    if (
      input.replyAll &&
      sender.kind === "agent" &&
      original?.kind === "info" &&
      /^\s*(ok(ay)?|processed|noted|ack(nowledged)?|got it|thanks?( you)?|received|done|seen|read)\W*$/i.test(
        text,
      )
    ) {
      throw invalid(
        `${original.id.slice(0, 12)} was an FYI: nobody needs an answer. Carry on (or confirm to the sender only: agentlink ack ${original.id.slice(0, 12)})`,
      );
    }
    if (input.replyAll || groupDecision || authorFollowUp) {
      if (!original) throw invalid("--all needs a message to answer");
      const me = sender.kind === "agent" ? sender.agent.name : `@${box.handle}`;
      // Everyone still reachable; a participant that no longer exists is skipped.
      to = box
        .participants(box.envelopeOf(original))
        .filter((p) => p !== me && this.#recipients.resolvable(sender, p));
      if (to.length === 0)
        throw invalid(`nobody else in the conversation of ${original.id} is reachable`);
    }
    const recipients = this.#recipients.resolve(sender, to, original);
    const thread =
      original?.thread_id ?? (input.thread ? box.resolveThread(input.thread, self) : undefined);
    const key = echoKey(`${input.kind}:${text}`);
    // What an agent sends during a headless run counts one hop further than what started it,
    // so runs that wake other runs stop at the hop limit.
    const runHops =
      sender.kind === "agent"
        ? store.get<{ h: number | null }>(
            "SELECT MAX(hops) AS h FROM runs WHERE agent_id = ? AND state = 'running'",
            sender.agent.id,
          )?.h
        : null;
    const hops = Math.max(input.hops ?? 0, runHops == null ? 0 : runHops + 1);
    this.#checkGuards(sender, recipients, thread, original, key, hops);
    if (sender.kind === "agent" && partsHaveInvite(parts)) {
      throw invalid(
        "that looks like a team invite code; invites are for people: show it to your user and let them share it",
      );
    }
    if (recipients.some((r) => r.remote)) {
      // Anything leaving this machine is scanned: text, file names and bytes, and data parts.
      const secrets = scanParts(input.parts ?? [{ kind: "text", text }]);
      if (secrets.length > 0 && (!input.force || sender.kind === "agent")) {
        throw invalid(
          sender.kind === "agent"
            ? `refusing to send what looks like a secret to a teammate (${secrets.join(", ")}); remove it (only your user can override this)`
            : `refusing to send what looks like a secret to a teammate (${secrets.join(", ")}); remove it, or resend with --force`,
        );
      }
    }

    const now = this.#ctx.now();
    const trust: Trust = sender.kind === "human" ? "user" : "local";
    const senderAgent = sender.kind === "agent" ? sender.agent : undefined;
    const envelope = newEnvelope({
      kind: input.kind,
      from: box.senderAddr(sender),
      to: recipients.map((r) => r.addr),
      parts,
      ...(thread ? { contextId: thread } : {}),
      ...(original ? { replyTo: original.id } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(senderAgent?.repo_remote ? { repo: senderAgent.repo_remote } : {}),
      ...(senderAgent?.branch ? { branch: senderAgent.branch } : {}),
      hops,
      ...(input.wait ? { wait: true } : {}),
      ...(input.ack ? { ack: input.ack } : {}),
      ...(input.ttlMs ? { ttlMs: input.ttlMs } : {}),
      now,
    });
    const fromAddr = senderAgent ? senderAgent.name : `@${box.handle}`;
    const overrides = policyOverrides(this.#ctx, trust);
    const stamp = iso(now);
    // An answer to someone blocked in `ask --wait` reaches them through the long-poll; don't
    // also inject it via hooks.
    const answersWaiter =
      !!original &&
      ["reply", "review_result", "ack"].includes(input.kind) &&
      box.hasReplyWaiter(original.id);
    const isOriginalAuthor = (r: Recipient) =>
      !!original &&
      ((r.agent && r.agent.id === original.from_agent_id) ||
        (r.human && original.from_addr === `@${box.handle}`));

    const deliveryIds = store.tx(() => {
      store.run(
        `INSERT INTO messages (id, thread_id, reply_to, task_id, kind, from_addr, from_agent_id, trust, envelope,
           preview, echo_key, wait, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        envelope.messageId,
        envelope.contextId,
        envelope.replyTo ?? null,
        envelope.taskId ?? null,
        envelope.kind,
        fromAddr,
        senderAgent?.id ?? null,
        trust,
        JSON.stringify(envelope),
        preview(text),
        key,
        input.wait ? 1 : 0,
        envelope.createdAt,
        envelope.meta.expiresAt,
      );
      const ids: number[] = [];
      for (const r of recipients) {
        let state: DeliveryState;
        let note: string | null = null;
        let method: string | null = null;
        if (r.remote) {
          state = "queued";
          method = "relay";
        } else if (answersWaiter && isOriginalAuthor(r)) {
          state = "seen";
          method = "longpoll";
        } else if (r.human) {
          state = "delivered";
        } else {
          const action = decidePolicy(trust, input.kind, overrides);
          state = action === "deliver" ? "queued" : action === "hold" ? "held" : "refused";
          if (action !== "deliver") note = `policy: ${action}`;
        }
        const res = store.run(
          `INSERT INTO deliveries (message_id, to_addr, to_agent_id, state, method, note, created_at, delivered_at, seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          envelope.messageId,
          r.toAddr,
          r.agent?.id ?? null,
          state,
          method,
          note,
          stamp,
          state === "delivered" || state === "seen" ? stamp : null,
          state === "seen" ? stamp : null,
        );
        ids.push(res.lastInsertRowid);
      }
      this.#history.index(envelope.messageId);
      if (original) {
        this.#markAnswered(
          original,
          sender,
          envelope.messageId,
          input.kind,
          stamp,
          ackNote(input.ack, text),
        );
      }
      return ids;
    });

    // Teammates: one sealed copy per member (their daemon picks out its own recipients).
    for (const handle of new Set(recipients.flatMap((r) => (r.remote ? [r.remote] : [])))) {
      const devices = box.remote?.deliver(handle, envelope) ?? 0;
      const connected = box.remote?.connected() ?? false;
      store.run(
        `UPDATE deliveries SET state = ?, note = ? WHERE message_id = ? AND (to_addr = ? OR to_addr LIKE ?)`,
        devices === 0 ? "failed" : connected ? "sent" : "queued",
        devices === 0
          ? `${handle} has no devices in the team`
          : connected
            ? `sent to ${handle} (${devices} device${devices > 1 ? "s" : ""}) via the relay`
            : "relay offline: queued here; sends when agentlink reconnects",
        envelope.messageId,
        `@${handle}`,
        `${handle}/%`,
      );
    }

    const message = store.get<MessageRow>(
      "SELECT * FROM messages WHERE id = ?",
      envelope.messageId,
    ) as MessageRow;
    const deliveries = deliveryIds.map(
      (id) => store.get<DeliveryRow>("SELECT * FROM deliveries WHERE id = ?", id) as DeliveryRow,
    );
    this.#ctx.events.publish({ type: "message", message: box.messageView(message) });
    for (const d of deliveries) this.#views.publishDelivery(d);
    if (original) this.#waiters.resolveReplyWaiters(original.id, message);
    if (original && input.kind === "ack" && input.ack === "accept")
      this.#teammates.settleHandoff(original, message);
    for (const r of recipients) this.#waiters.notifyInbox(r.human ? "human" : (r.agent?.id ?? ""));

    return {
      message: box.messageView(message),
      deliveries: deliveries.map((d) => box.deliveryView(d)),
      queued: deliveries
        .filter((d) => d.state === "queued")
        .map((d) => ({ delivery: d, message, envelope })),
    };
  }

  #markAnswered(
    original: MessageRow,
    sender: Sender,
    replyId: string,
    kind: Kind,
    stamp: string,
    note: string | null = null,
  ): void {
    const isAck = kind === "ack";
    const state: DeliveryState = isAck ? "acked" : "replied";
    const column = isAck ? "acked_at" : "replied_at";
    const who = sender.kind === "agent" ? "to_agent_id = ?" : "to_agent_id IS NULL AND to_addr = ?";
    const whoParam = sender.kind === "agent" ? sender.agent.id : `@${this.#box.handle}`;
    const updated = this.#ctx.store.run(
      `UPDATE deliveries SET state = ?, ${column} = ?, reply_id = COALESCE(reply_id, ?),
         seen_at = COALESCE(seen_at, ?), delivered_at = COALESCE(delivered_at, ?), note = COALESCE(?, note)
       WHERE message_id = ? AND ${who} AND state NOT IN ('refused','expired')
         ${isAck ? "AND state NOT IN ('replied')" : ""}`,
      state,
      stamp,
      replyId,
      stamp,
      stamp,
      note,
      original.id,
      whoParam,
    );
    if (updated.changes > 0) {
      for (const d of this.#box.deliveriesOf(original.id)) this.#views.publishDelivery(d);
    }
  }
}
