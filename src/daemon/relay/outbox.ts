import { WebSocket } from "ws";
import type { ServerFrame } from "../../relay/protocol.ts";
import type { DaemonContext } from "../context.ts";

/** Sends awaiting the relay's answer at a time; outbox flushes go out in steps of this. */
const SEND_WINDOW = 100;
/** Unanswered sends are sent again after this (and the outbox is re-checked as often). */
export const RESEND_MS = 30_000;
/** Receipts kept for devices off the team, and for how long. */
const WAITING_MAX = 1_000;
const WAITING_MS = 15 * 60_000;
/** Accepted frames remembered until answered (the relay reports drops by frame id), at most. */
const SENT_MAX = 50_000;
const SENT_MS = 8 * 24 * 3600_000;

export interface OutboxLink {
  /** Welcomed by the relay. */
  ready(): boolean;
  ws(): WebSocket | undefined;
  /** The relay accepted a frame carrying `messageId` for `handle`. */
  sent(messageId: string, handle: string): void;
  /** The relay refused (or dropped unread) a frame carrying `messageId` for `handle` for good. */
  failed(messageId: string, handle: string, note: string): void;
}

/**
 * Frames for the relay, kept in the store's outbox until the relay answers them, then in
 * sent_frames until delivered (the relay reports drops by frame id).
 */
export class Outbox {
  readonly #ctx: DaemonContext;
  readonly #link: OutboxLink;
  /** Outbox rows sent on this connection and not answered yet (id → when). */
  readonly #pending = new Map<string, number>();
  /** After a rate refusal: nothing goes out before `#holdUntil`, then one frame at a time. */
  #rateBackoff = 0;
  #holdUntil = 0;
  #pumpTimer: NodeJS.Timeout | undefined;
  /** Receipts refused because their device had left the team, oldest first. */
  #waiting: { id: string; frame: string; to: string; at: number }[] = [];

  constructor(ctx: DaemonContext, link: OutboxLink) {
    this.#ctx = ctx;
    this.#link = link;
  }

  /** A new connection was welcomed: nothing is pending on it and no rate refusal holds it up. */
  reset(): void {
    this.#pending.clear();
    this.#rateBackoff = 0;
    this.#holdUntil = 0;
  }

  /** The connection closed: what was pending on it goes out again on the next one. */
  disconnected(): void {
    this.#pending.clear();
  }

  stop(): void {
    clearTimeout(this.#pumpTimer);
  }

  add(
    frame: Record<string, unknown> & { id: string },
    meta?: { messageId: string; handle: string },
  ): void {
    this.#ctx.store.run(
      "INSERT OR REPLACE INTO outbox (id, frame, created_at, message_id, handle) VALUES (?, ?, ?, ?, ?)",
      frame.id,
      JSON.stringify(frame),
      new Date().toISOString(),
      meta?.messageId ?? null,
      meta?.handle ?? null,
    );
    this.pump();
  }

  /**
   * Sends waiting outbox rows, oldest first, keeping at most SEND_WINDOW unanswered (one while
   * recovering from a rate refusal). Receipts and messages share the outbox and its pace.
   */
  pump(): void {
    const ws = this.#link.ws();
    if (!this.#link.ready() || ws?.readyState !== WebSocket.OPEN) return;
    const wait = this.#holdUntil - Date.now();
    if (wait > 0) {
      clearTimeout(this.#pumpTimer);
      this.#pumpTimer = setTimeout(() => this.pump(), wait);
      this.#pumpTimer.unref();
      return;
    }
    const room = (this.#rateBackoff ? 1 : SEND_WINDOW) - this.#pending.size;
    if (room <= 0) return;
    const rows = this.#ctx.store
      .all<{ id: string; frame: string }>(
        "SELECT id, frame FROM outbox ORDER BY created_at, id LIMIT ?",
        this.#pending.size + room,
      )
      .filter((r) => !this.#pending.has(r.id))
      .slice(0, room);
    for (const row of rows) {
      this.#pending.set(row.id, Date.now());
      ws.send(row.frame);
    }
  }

  /** The relay accepted frame `id`. */
  sent(id: string): void {
    const row = this.#ctx.store.get<{ message_id: string | null; handle: string | null }>(
      "SELECT message_id, handle FROM outbox WHERE id = ?",
      id,
    );
    this.#ctx.store.run("DELETE FROM outbox WHERE id = ?", id);
    this.#pending.delete(id);
    if (Date.now() >= this.#holdUntil) this.#rateBackoff = 0;
    if (row?.message_id && row.handle) {
      this.#ctx.store.run(
        "INSERT OR REPLACE INTO sent_frames (id, message_id, handle, at) VALUES (?, ?, ?, ?)",
        id,
        row.message_id,
        row.handle,
        new Date().toISOString(),
      );
      this.#link.sent(row.message_id, row.handle);
    }
    this.pump();
  }

  /** The relay dropped these accepted frames unread. */
  dropped(frame: Extract<ServerFrame, { t: "dropped" }>): void {
    for (const id of frame.ids) {
      const row = this.#ctx.store.get<{ message_id: string; handle: string }>(
        "SELECT message_id, handle FROM sent_frames WHERE id = ?",
        id,
      );
      if (!row) continue;
      this.#ctx.store.run("DELETE FROM sent_frames WHERE id = ?", id);
      this.#link.failed(
        row.message_id,
        row.handle,
        frame.reason === "removed"
          ? `not delivered: ${row.handle}'s device left the team before reading it`
          : `not delivered: ${row.handle}'s device did not collect it from the relay within 7 days`,
      );
    }
  }

  /** The relay refused a frame: a rate refusal is retried after a pause, anything else fails. */
  refused(frame: Extract<ServerFrame, { t: "error" }>): void {
    const row = frame.ref
      ? this.#ctx.store.get<{ message_id: string | null; handle: string | null; frame: string }>(
          "SELECT message_id, handle, frame FROM outbox WHERE id = ?",
          frame.ref,
        )
      : undefined;
    if (frame.ref) this.#pending.delete(frame.ref);
    if (frame.code === "rate") {
      // One step per pause (a burst gets many refusals at once).
      if (Date.now() >= this.#holdUntil) {
        this.#rateBackoff = Math.min(Math.max(this.#rateBackoff * 2, 2_000), 60_000);
        this.#holdUntil = Date.now() + this.#rateBackoff;
      }
      this.pump();
      return;
    }
    if (!row) return;
    this.#ctx.store.run("DELETE FROM outbox WHERE id = ?", frame.ref as string);
    // A receipt for a device that left the team waits for it to come back (e.g. re-joining).
    if (frame.code === "unknown_device" && !row.message_id) {
      const to = String((JSON.parse(row.frame) as { to?: unknown }).to);
      this.#waiting.push({ id: frame.ref as string, frame: row.frame, to, at: Date.now() });
      if (this.#waiting.length > WAITING_MAX) this.#waiting.shift();
    } else if (row.message_id && row.handle)
      this.#link.failed(
        row.message_id,
        row.handle,
        `not sent: the relay refused it: ${frame.message}`,
      );
    this.pump();
  }

  /** Queues waiting receipts for devices back in the team; drops those that stayed away. */
  release(inTeam: (deviceId: string) => boolean): void {
    if (this.#waiting.length === 0) return;
    const waiting = this.#waiting;
    this.#waiting = [];
    let gone = 0;
    for (const w of waiting) {
      if (inTeam(w.to)) {
        this.#ctx.store.run(
          "INSERT OR REPLACE INTO outbox (id, frame, created_at) VALUES (?, ?, ?)",
          w.id,
          w.frame,
          new Date().toISOString(),
        );
      } else if (Date.now() - w.at > WAITING_MS) gone++;
      else this.#waiting.push(w);
    }
    if (gone) this.#ctx.log.info("dropped receipts for devices that left the team", { gone });
  }

  /** Sends again what the relay never answered (e.g. dropped as over its frame budget); prunes. */
  resendStale(): void {
    for (const [id, at] of this.#pending)
      if (Date.now() - at >= RESEND_MS) this.#pending.delete(id);
    this.pump();
    this.#ctx.store.run(
      "DELETE FROM sent_frames WHERE at < ?",
      new Date(Date.now() - SENT_MS).toISOString(),
    );
    this.#ctx.store.run(
      "DELETE FROM sent_frames WHERE id IN (SELECT id FROM sent_frames ORDER BY at DESC LIMIT -1 OFFSET ?)",
      SENT_MAX,
    );
  }
}
