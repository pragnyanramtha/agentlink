import { type Addr, type Envelope, EnvelopeSchema } from "../core/envelope.ts";
import type { RenderItem } from "../core/render.ts";
import type { DaemonContext } from "./context.ts";
import { History } from "./mailbox/history.ts";
import { Inbox } from "./mailbox/inbox.ts";
import { Recipients } from "./mailbox/recipients.ts";
import { Outbox } from "./mailbox/send.ts";
import { Teammates } from "./mailbox/teammates.ts";
import type {
  InboxTarget,
  MessageFilter,
  RemoteRouter,
  SearchRow,
  SendInput,
  SendResult,
  ThreadStatus,
  ThreadSummary,
  WaitOutcome,
} from "./mailbox/types.ts";
import { Views } from "./mailbox/views.ts";
import { Waiters } from "./mailbox/waiters.ts";
import { isLive, type Registry } from "./registry.ts";
import { ensureSearchIndex } from "./store/search.ts";
import type {
  AgentRow,
  DeliveryRow,
  DeliveryState,
  InboxItem,
  MessageRow,
  Sender,
} from "./types.ts";

export { remoteHandleOf } from "./mailbox/shared.ts";
export type {
  InboxTarget,
  MessageFilter,
  RemoteInfo,
  RemoteRouter,
  SearchRow,
  SendInput,
  SendResult,
  ThreadStatus,
  ThreadSummary,
  WaitOutcome,
} from "./mailbox/types.ts";

export class Mailbox {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly #waiters: Waiters;
  readonly #views: Views;
  readonly #history: History;
  readonly #inbox: Inbox;
  readonly #teammates: Teammates;
  readonly #outbox: Outbox;
  remote: RemoteRouter | undefined;
  /** Full-text index available (SQLite FTS5); otherwise search uses LIKE. */
  readonly fts: boolean;

  constructor(ctx: DaemonContext, registry: Registry) {
    this.#ctx = ctx;
    this.#registry = registry;
    // AGENTLINK_NO_FTS=1 (tests) exercises the LIKE fallback.
    this.fts =
      process.env.AGENTLINK_NO_FTS !== "1" && ctx.store.tx(() => ensureSearchIndex(ctx.store.db));
    this.#waiters = new Waiters(ctx, this);
    this.#views = new Views(ctx, registry, this);
    this.#history = new History(ctx, registry, this);
    const parts = { views: this.#views, waiters: this.#waiters, history: this.#history };
    this.#inbox = new Inbox(ctx, registry, this, parts);
    this.#teammates = new Teammates(ctx, registry, this, parts);
    this.#outbox = new Outbox(ctx, this, {
      ...parts,
      recipients: new Recipients(ctx, registry, this),
      teammates: this.#teammates,
    });
  }

  /** How this machine is addressed: its team handle when in a team (it may differ from config). */
  get handle(): string {
    return this.remote?.selfHandle ?? this.#ctx.config.handle;
  }

  get paused(): boolean {
    return this.#ctx.store.getMeta("paused") === "1";
  }

  senderAddr(sender: Sender): Addr {
    return sender.kind === "agent"
      ? { member: this.handle, agent: sender.agent.name, role: "agent" }
      : { member: this.handle, role: "human" };
  }

  // ---------------------------------------------------------------- lookups

  /** With a `viewer`, messages it may not see don't exist (same error as an unknown id). */
  resolveMessage(idOrPrefix: string, viewer?: InboxTarget): MessageRow {
    return this.#history.resolveMessage(idOrPrefix, viewer);
  }

  /**
   * A thread id, or the id (or unique prefix) of any message in the thread. With a `viewer`, only
   * threads in which it can see a message exist.
   */
  resolveThread(idOrPrefix: string, viewer?: InboxTarget): string {
    return this.#history.resolveThread(idOrPrefix, viewer);
  }

  envelopeOf(message: MessageRow): Envelope {
    return EnvelopeSchema.parse(JSON.parse(message.envelope));
  }

  deliveriesOf(messageId: string): DeliveryRow[] {
    return this.#ctx.store.all<DeliveryRow>(
      "SELECT * FROM deliveries WHERE message_id = ? ORDER BY id",
      messageId,
    );
  }

  // ---------------------------------------------------------------- sending

  send(sender: Sender, input: SendInput): SendResult {
    return this.#outbox.send(sender, input);
  }

  // ---------------------------------------------------------------- teammates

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
    return this.#teammates.receiveRemote(raw, fromHandle);
  }

  /** The relay accepted our copy for `handle`: queued (relay was offline) becomes sent. */
  markRelaySent(messageId: string, handle: string): void {
    this.#teammates.markRelaySent(messageId, handle);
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
    return this.#teammates.applyReceipt(fromHandle, receipt, opts);
  }

  // ---------------------------------------------------------------- reading

  inbox(target: InboxTarget, opts: { unreadOnly?: boolean; limit?: number } = {}): InboxItem[] {
    return this.#inbox.inbox(target, opts);
  }

  /** Asks, requests and handoffs addressed to `target` that it has not answered yet, oldest first. */
  todo(target: InboxTarget): InboxItem[] {
    return this.#inbox.todo(target);
  }

  /** Queued deliveries for an agent, oldest first (not marked). */
  pending(agentId: string, filter?: (item: InboxItem) => boolean): InboxItem[] {
    return this.#inbox.pending(agentId, filter);
  }

  /** Takes queued deliveries for injection and marks them seen. Nothing while paused/muted. */
  drain(agent: AgentRow, method: string, filter?: (item: InboxItem) => boolean): InboxItem[] {
    return this.#inbox.drain(agent, method, filter);
  }

  markSeen(deliveryIds: number[], method: string, state: DeliveryState = "seen"): void {
    this.#inbox.markSeen(deliveryIds, method, state);
  }

  /**
   * Puts handed-over deliveries back in the queue: a headless run ended before reading them
   * (`delivered`), or a hook's answer never reached the agent (`seen`).
   */
  requeue(deliveryIds: number[], from: "delivered" | "seen" = "delivered"): void {
    this.#inbox.requeue(deliveryIds, from);
  }

  /** Unread mail and unanswered asks/requests/handoffs for `target` (as in inbox and todo). */
  counts(target: InboxTarget): { unread: number; todo: number } {
    return this.#inbox.counts(target);
  }

  /** An answer to something this recipient asked (answers to others in a group don't wake). */
  answersExpecting(item: InboxItem): boolean {
    return this.#views.answersExpecting(item);
  }

  /** Everyone in a message's conversation (sender and recipients), as addressed from here. */
  participants(env: Pick<Envelope, "from" | "to">): string[] {
    return this.#views.participants(env);
  }

  renderItem(item: InboxItem): RenderItem {
    return this.#views.renderItem(item);
  }

  render(items: InboxItem[], recipient: string): string {
    return this.#views.render(items, recipient);
  }

  thread(threadId: string): { message: MessageRow; deliveries: DeliveryRow[] }[] {
    const id = this.resolveThread(threadId);
    return this.#ctx.store
      .all<MessageRow>("SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at, id", id)
      .map((message) => ({ message, deliveries: this.deliveriesOf(message.id) }));
  }

  allowThread(threadId: string, extra: number): void {
    const id = this.resolveThread(threadId);
    this.#ctx.store.run(
      `INSERT INTO thread_state (thread_id, extra_allowance) VALUES (?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET extra_allowance = extra_allowance + excluded.extra_allowance`,
      id,
      extra,
    );
  }

  // ---------------------------------------------------------------- waiting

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
    return this.#waiters.waitForReplies(messageId, expected, timeoutMs, signal);
  }

  /** Single-recipient form of waitForReplies. */
  waitForReply(messageId: string, timeoutMs: number, signal?: AbortSignal): Promise<WaitOutcome> {
    return this.#waiters.waitForReply(messageId, timeoutMs, signal);
  }

  hasReplyWaiter(messageId: string): boolean {
    return this.#waiters.hasReplyWaiter(messageId);
  }

  waitForInbox(target: InboxTarget, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    return this.#waiters.waitForInbox(target, timeoutMs, signal);
  }

  // ---------------------------------------------------------------- approvals

  /** Holds waiting for this machine's person (a teammate's "held" receipt is theirs to decide). */
  held(): InboxItem[] {
    return this.#inbox.held();
  }

  decide(deliveryId: number, decision: "approve" | "deny", by: string): InboxItem {
    return this.#inbox.decide(deliveryId, decision, by);
  }

  // ---------------------------------------------------------------- expiry

  /** Expires undelivered mail past its TTL and tells local senders. Returns expired count. */
  expireSweep(): number {
    return this.#inbox.expireSweep();
  }

  /** Queues a system notice (from "agentlink") for a local agent. */
  notify(agent: AgentRow, text: string): InboxItem {
    return this.#inbox.notify(agent, text);
  }

  // ---------------------------------------------------------------- history

  /** Agents see what they sent or what reached them (not held or refused); you see everything. */
  visibleTo(viewer: InboxTarget, m: MessageRow): boolean {
    return this.#views.visibleTo(viewer, m);
  }

  /** The newest `limit` messages matching `f` that `viewer` may see, oldest first. */
  history(viewer: InboxTarget, f: MessageFilter, limit: number): MessageRow[] {
    return this.#history.history(viewer, f, limit);
  }

  /**
   * Compact search hits, newest first. `q` is plain words (all must match, as prefixes); no
   * query syntax reaches FTS5. Without `q`, lists what the filters match.
   */
  search(
    viewer: InboxTarget,
    f: MessageFilter,
    q: string | undefined,
    limit: number,
    offset: number,
  ): SearchRow[] {
    return this.#history.search(viewer, f, q, limit, offset);
  }

  /** Conversations by last activity, built only from messages `viewer` may see. */
  threads(
    viewer: InboxTarget,
    opts: { limit: number; offset: number; with?: string; open?: boolean },
  ): (ThreadSummary & ThreadStatus)[] {
    return this.#history.threads(viewer, opts);
  }

  /** Who still owes answers in a thread and what is held, from the messages `viewer` sees. */
  threadStatus(threadId: string, viewer: InboxTarget): ThreadStatus {
    return this.#history.threadStatus(threadId, viewer);
  }

  /**
   * Deletes messages older than `olderThanMs` whose every delivery is finished: read (and, for
   * asks/requests/handoffs/reviews, answered), refused, expired or failed. Never unread, held,
   * queued or in-flight mail, nor a message someone is blocked waiting on.
   */
  prune(
    olderThanMs: number,
    dryRun = false,
  ): {
    dryRun: boolean;
    cutoff: string;
    messages: number;
    deliveries: number;
    threads: number;
    kept: number;
  } {
    return this.#history.prune(olderThanMs, dryRun);
  }

  // ---------------------------------------------------------------- views

  /** With a viewer, adds `re` (the parent message) when the viewer may see it. */
  messageView(m: MessageRow, viewer?: InboxTarget): Record<string, unknown> {
    return this.#views.messageView(m, viewer);
  }

  deliveryView(d: DeliveryRow): Record<string, unknown> {
    return this.#views.deliveryView(d);
  }

  /** Recipients' presence summary, used for sender-facing notes. */
  presenceOf(agentId: string): AgentRow | undefined {
    return this.#registry.byId(agentId);
  }

  isLiveAgent(agentId: string): boolean {
    const a = this.#registry.byId(agentId);
    return !!a && isLive(a);
  }
}
