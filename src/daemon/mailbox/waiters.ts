import type { DaemonContext } from "../context.ts";
import type { Mailbox } from "../mailbox.ts";
import type { DeliveryRow, MessageRow } from "../types.ts";
import type { InboxTarget, WaitOutcome } from "./types.ts";

/** Callers blocked on answers to a message (`ask --wait`) or on new mail (inbox long-polls). */
export class Waiters {
  readonly #ctx: DaemonContext;
  readonly #box: Mailbox;
  readonly #replyWaiters = new Map<string, Set<() => void>>();
  readonly #inboxWaiters = new Map<string, Set<() => void>>();

  constructor(ctx: DaemonContext, box: Mailbox) {
    this.#ctx = ctx;
    this.#box = box;
  }

  /**
   * Waits for answers (reply / review_result / ack) to `messageId` from `expected` recipients.
   * Ends early when every recipient has answered or failed (unknown agent, refused, expired).
   */
  waitForReplies(
    messageId: string,
    expected: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ replies: MessageRow[]; failed: DeliveryRow[]; timedOut: boolean }> {
    const snapshot = () => {
      const replies = this.#ctx.store.all<MessageRow>(
        "SELECT * FROM messages WHERE reply_to = ? AND kind IN ('reply','review_result','ack') ORDER BY created_at",
        messageId,
      );
      const deliveries = this.#box.deliveriesOf(messageId);
      const failed = deliveries.filter((d) => ["failed", "refused", "expired"].includes(d.state));
      const answered = new Set(replies.map((r) => r.from_agent_id ?? r.from_addr)).size;
      const done =
        (deliveries.length > 0 && failed.length === deliveries.length) ||
        answered >= Math.max(1, expected - failed.length);
      return { replies, failed, done };
    };
    const first = snapshot();
    if (first.done)
      return Promise.resolve({ replies: first.replies, failed: first.failed, timedOut: false });
    return new Promise((resolve) => {
      const set = this.#replyWaiters.get(messageId) ?? new Set();
      const finish = (timedOut: boolean) => {
        clearTimeout(timer);
        set.delete(poke);
        if (set.size === 0) this.#replyWaiters.delete(messageId);
        try {
          const { replies, failed } = snapshot();
          resolve({ replies, failed, timedOut });
        } catch {
          resolve({ replies: [], failed: [], timedOut: true }); // daemon shutting down
        }
      };
      const poke = () => {
        try {
          if (snapshot().done) finish(false);
        } catch {
          finish(true);
        }
      };
      const timer = setTimeout(() => finish(true), timeoutMs);
      signal?.addEventListener("abort", () => finish(true), { once: true });
      set.add(poke);
      this.#replyWaiters.set(messageId, set);
    });
  }

  /** Single-recipient form of waitForReplies. */
  async waitForReply(
    messageId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<WaitOutcome> {
    const r = await this.#box.waitForReplies(messageId, 1, timeoutMs, signal);
    if (r.replies[0]) return { kind: "reply", message: r.replies[0] };
    if (r.failed.length && !r.timedOut) return { kind: "failed", deliveries: r.failed };
    return { kind: "timeout" };
  }

  /** Re-checks waits on `messageId` (a delivery failed). */
  checkFailed(messageId: string): void {
    for (const poke of [...(this.#replyWaiters.get(messageId) ?? [])]) poke();
  }

  resolveReplyWaiters(originalId: string, reply: MessageRow): void {
    if (!["reply", "review_result", "ack"].includes(reply.kind)) return;
    for (const poke of [...(this.#replyWaiters.get(originalId) ?? [])]) poke();
  }

  hasReplyWaiter(messageId: string): boolean {
    return (this.#replyWaiters.get(messageId)?.size ?? 0) > 0;
  }

  waitForInbox(target: InboxTarget, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const key = "agent" in target ? target.agent.id : "human";
    return new Promise((resolve) => {
      const set = this.#inboxWaiters.get(key) ?? new Set();
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        set.delete(done);
        if (set.size === 0 && this.#inboxWaiters.get(key) === set) this.#inboxWaiters.delete(key);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      signal?.addEventListener("abort", done, { once: true });
      set.add(done);
      this.#inboxWaiters.set(key, set);
    });
  }

  notifyInbox(key: string): void {
    for (const fn of this.#inboxWaiters.get(key) ?? []) fn();
  }
}
