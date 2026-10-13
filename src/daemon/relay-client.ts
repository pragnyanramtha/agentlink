import { WebSocket } from "ws";
import {
  type DeviceKeys,
  open,
  randomToken,
  seal,
  sha256,
  signJson,
  verifyJson,
} from "../core/crypto.ts";
import { AgentLinkError } from "../core/errors.ts";
import { ulid } from "../core/ids.ts";
import {
  type Sealable,
  SealableSchema,
  type ServerFrame,
  ServerFrameSchema,
  type SignedMember,
} from "../relay/protocol.ts";
import type { DaemonContext } from "./context.ts";
import { RemoteDirectory } from "./relay/directory.ts";
import { aad, firstFrame, type Mode, sealPresence } from "./relay/frames.ts";
import { Outbox, RESEND_MS } from "./relay/outbox.ts";
import type { Inbound, RemoteAgent, RemoteMember } from "./relay/remote.ts";
import type { TeamState } from "./team.ts";

export { fetchCode } from "./relay/fetch-code.ts";
export { LeaveClient } from "./relay/leave-client.ts";
export {
  type Inbound,
  type RemoteAgent,
  type RemoteMember,
  sanitizeRemoteAgent,
} from "./relay/remote.ts";

/** Messages from devices missing from the roster, held at the relay for at most this long. */
const UNKNOWN_MAX = 1_000;
const UNKNOWN_SENDER_MS = 10 * 60_000;

/** Keeps one authenticated WebSocket to the team relay; seals, verifies and routes traffic. */
export class RelayClient {
  readonly #ctx: DaemonContext;
  readonly #team: TeamState;
  readonly #keys: DeviceKeys;
  readonly #dir: RemoteDirectory;
  readonly #outbox: Outbox;
  readonly #waiters = new Map<string, (f: ServerFrame) => void>();
  #ws: WebSocket | undefined;
  #ready = false;
  #stopped = false;
  #backoff = 1_000;
  #mode: Mode;
  #onWelcome: ((error?: Error) => void) | undefined;
  #tick: NodeJS.Timeout | undefined;
  #acks: string[] = [];
  #ackTimer: NodeJS.Timeout | undefined;
  /** Messages (relay id) from devices missing from the roster: sender and when first seen. */
  readonly #unknown = new Map<string, { from: string; at: number }>();
  #unknownTimer: NodeJS.Timeout | undefined;
  /** How long a message from a device missing from the roster may wait for it (tests). */
  unknownSenderMs = UNKNOWN_SENDER_MS;
  onInbound?: (msg: Inbound) => void;
  /** The relay accepted a frame carrying `messageId` for `handle`. */
  onSent?: (messageId: string, handle: string) => void;
  /** The relay refused (or dropped unread) a frame carrying `messageId` for `handle` for good. */
  onFailed?: (messageId: string, handle: string, note: string) => void;
  onRoster?: () => void;
  presenceSource?: () => Omit<RemoteAgent, "member" | "deviceId" | "at">[];

  constructor(
    ctx: DaemonContext,
    team: TeamState,
    keys: DeviceKeys,
    mode: Mode = { kind: "hello" },
  ) {
    this.#ctx = ctx;
    this.#team = team;
    this.#keys = keys;
    this.#mode = mode;
    this.#dir = new RemoteDirectory(ctx, team, keys.deviceId);
    this.#outbox = new Outbox(ctx, {
      ready: () => this.#ready,
      ws: () => this.#ws,
      sent: (messageId, handle) => this.onSent?.(messageId, handle),
      failed: (messageId, handle, note) => this.onFailed?.(messageId, handle, note),
    });
  }

  get team(): TeamState {
    return this.#team;
  }

  get connected(): boolean {
    return this.#ready;
  }

  get deviceId(): string {
    return this.#keys.deviceId;
  }

  members(): RemoteMember[] {
    return this.#dir.members(this.#ready);
  }

  /** Host name a device last reported, falling back to the name in its member record. */
  hostOf(deviceId: string): string | undefined {
    return this.#dir.hostOf(deviceId);
  }

  handles(): string[] {
    return [...new Set(this.members().map((m) => m.handle))];
  }

  remoteAgents(): RemoteAgent[] {
    return this.#dir.remoteAgents();
  }

  /** Starts (and keeps) the connection. For create/join, resolves once the relay welcomed us. */
  start(): Promise<void> {
    this.#stopped = false;
    clearInterval(this.#tick);
    this.#tick = setInterval(() => this.#outbox.resendStale(), RESEND_MS);
    this.#tick.unref();
    return new Promise((resolve, reject) => {
      this.#onWelcome = (error) => (error ? reject(error) : resolve());
      this.#connect();
    });
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#tick);
    this.#outbox.stop();
    clearTimeout(this.#unknownTimer);
    clearTimeout(this.#presenceTimer);
    this.#presenceTimer = undefined;
    this.#unknownTimer = undefined;
    this.#flushAcks();
    this.#ws?.close();
    this.#failStart(new Error("stopped before the relay answered"));
  }

  /** Settles a pending create/join `start()` with an error (no-op once welcomed). */
  #failStart(error: Error): void {
    this.#onWelcome?.(error);
    this.#onWelcome = undefined;
  }

  #connect(): void {
    if (this.#stopped) return;
    const ws = new WebSocket(this.#team.relay, {
      handshakeTimeout: 10_000,
      maxPayload: 1024 * 1024,
    });
    this.#ws = ws;
    ws.on("open", () => ws.send(JSON.stringify(firstFrame(this.#mode, this.#team, this.#keys))));
    ws.on("message", (data) => {
      if (ws !== this.#ws) return; // a replaced socket
      try {
        const frame = ServerFrameSchema.safeParse(JSON.parse(String(data)));
        if (!frame.success) {
          this.#ctx.log.warn("ignoring a malformed relay frame", {
            error: frame.error.issues[0]?.message,
          });
          return;
        }
        this.#handle(frame.data);
      } catch (error) {
        this.#ctx.log.warn("relay frame failed", { error: String(error) });
      }
    });
    ws.on("close", (code) => {
      if (ws !== this.#ws) return; // a replaced socket
      const wasReady = this.#ready;
      this.#ready = false;
      this.#dir.clearOnline();
      this.#outbox.disconnected();
      this.#acks = [];
      if (this.#stopped) return;
      if (wasReady) this.#ctx.log.info("relay disconnected");
      if (code === 4000) {
        // The relay keeps one connection per device: another daemon with this device key took over.
        this.#ctx.log.warn(
          "another agentlink daemon is using this device's relay connection; this one stops",
        );
        this.#stopped = true;
        return;
      }
      if (this.#mode.kind !== "hello") {
        // A create/join is not retried blindly: the relay may already have applied it.
        this.#failStart(new Error(`the relay closed the connection (${code}) before answering`));
        this.#stopped = true;
        return;
      }
      const jitter = 0.5 + Math.random() / 2; // spread reconnects after a relay restart
      setTimeout(() => this.#connect(), this.#backoff * jitter).unref();
      this.#backoff = Math.min(this.#backoff * 2, 30_000);
    });
    ws.on("error", (error) => {
      if (ws !== this.#ws) return;
      this.#ctx.log.debug("relay connection error", { error: String(error) });
      if (this.#mode.kind !== "hello") {
        this.#failStart(new Error(`cannot reach relay ${this.#team.relay}: ${error.message}`));
        this.#stopped = true;
      }
    });
  }

  #handle(frame: ServerFrame): void {
    switch (frame.t) {
      case "welcome":
        this.#ready = true;
        this.#backoff = 1_000;
        this.#mode = { kind: "hello" };
        for (const id of frame.online ?? []) this.#dir.setOnline(id, true);
        // Before the roster: what it queues (receipts for devices that are back) goes out once.
        this.#outbox.reset();
        this.#setRoster(frame.roster);
        this.#ctx.log.info("relay connected", {
          relay: this.#team.relay,
          team: this.#team.teamName,
        });
        this.#onWelcome?.();
        this.#onWelcome = undefined;
        this.#outbox.pump();
        this.publishPresence();
        return;
      case "roster":
        this.#setRoster(frame.roster);
        this.#outbox.pump(); // receipts waiting for a device that is back
        this.#replay(); // messages waiting for their sender to appear (a welcome resends them all)
        return;
      case "online":
        this.#dir.setOnline(frame.deviceId, frame.online);
        this.onRoster?.();
        return;
      case "presence":
        try {
          if (this.#dir.setPresence(frame.deviceId, frame.box, frame.at)) this.onRoster?.();
        } catch {
          this.#ctx.log.warn("undecryptable presence", { deviceId: frame.deviceId });
        }
        return;
      case "msg":
        this.#onMsg(frame);
        return;
      case "error":
        this.#ctx.log[frame.code === "rate" ? "debug" : "warn"]("relay error", {
          code: frame.code,
          message: frame.message,
        });
        if (frame.ref) this.#waiters.get(`ref:${frame.ref}`)?.(frame);
        if (this.#ready && (frame.code === "rate" || frame.ref)) this.#outbox.refused(frame);
        // Before the welcome, any refusal (bad invite, handle taken, …) ends a create/join.
        if (
          this.#onWelcome &&
          (!this.#ready || frame.code === "auth" || frame.code === "unknown_device")
        ) {
          this.#onWelcome(new Error(frame.message));
          this.#onWelcome = undefined;
          this.#stopped = true;
          this.#ws?.close();
        }
        return;
      case "ok":
        if (frame.ref) this.#waiters.get(`ref:${frame.ref}`)?.(frame);
        return;
      case "sent":
        this.#outbox.sent(frame.id);
        return;
      case "dropped":
        // Applied reports are acked so the relay forgets them; the rest come back at the
        // next welcome (each is a no-op once its sent_frames row is gone).
        this.#outbox.dropped(frame);
        if (this.#ws?.readyState === WebSocket.OPEN)
          this.#ws.send(JSON.stringify({ t: "dropped_ack", ids: frame.ids }));
        return;
      default:
        return;
    }
  }

  #setRoster(roster: SignedMember[]): void {
    this.#dir.setRoster(roster);
    this.#outbox.release((deviceId) => this.#dir.has(deviceId));
    this.onRoster?.();
  }

  /** Sends again the held messages whose sender the roster now lists. */
  #replay(): void {
    const ids = [...this.#unknown].filter(([, u]) => this.#dir.has(u.from)).map(([id]) => id);
    for (let i = 0; i < ids.length && this.#ws?.readyState === WebSocket.OPEN; i += 500)
      this.#ws.send(JSON.stringify({ t: "replay", ids: ids.slice(i, i + 500) }));
  }

  /**
   * A message from a device missing from the roster stays at the relay (it can't be verified yet)
   * until the roster lists the device; one that is still unknown after `unknownSenderMs` is dropped.
   */
  #hold(frame: Extract<ServerFrame, { t: "msg" }>): void {
    if (!this.#unknown.has(frame.id)) {
      if (this.#unknown.size >= UNKNOWN_MAX) return; // waits for the next connection
      this.#unknown.set(frame.id, { from: frame.from, at: Date.now() });
    }
    this.#unknownTimer ??= setTimeout(() => this.#expireUnknown(), this.unknownSenderMs);
    this.#unknownTimer.unref();
  }

  #expireUnknown(): void {
    this.#unknownTimer = undefined;
    let next = Number.POSITIVE_INFINITY;
    let dropped = 0;
    for (const [id, u] of this.#unknown) {
      const wait = u.at + this.unknownSenderMs - Date.now();
      if (wait > 0 || !this.#ready) next = Math.min(next, wait > 0 ? wait : 1_000);
      else if (this.#dir.has(u.from)) {
        this.#unknown.delete(id); // a replay went missing: the next connection brings it
      } else {
        this.#unknown.delete(id);
        this.#ack(id);
        dropped++;
      }
    }
    if (dropped)
      this.#ctx.log.warn("dropped messages from devices that never joined the team", { dropped });
    if (next < Number.POSITIVE_INFINITY) {
      this.#unknownTimer = setTimeout(() => this.#expireUnknown(), next);
      this.#unknownTimer.unref();
    }
  }

  #onMsg(frame: Extract<ServerFrame, { t: "msg" }>): void {
    const member = this.#dir.get(frame.from);
    if (!member) {
      this.#hold(frame);
      return;
    }
    this.#unknown.delete(frame.id);
    let raw: Record<string, unknown>;
    let inner: Sealable;
    try {
      raw = JSON.parse(
        open(
          this.#keys,
          frame.blob,
          aad(this.#team.teamId, frame.from, this.#keys.deviceId),
        ).toString("utf8"),
      );
      inner = SealableSchema.parse(raw);
    } catch {
      this.#ctx.log.warn("dropping a message that failed to decrypt", { from: frame.from });
      this.#ack(frame.id);
      return;
    }
    // The signature covers the payload as sent (the parsed copy drops unknown fields).
    const { sig: _, ...signed } = raw;
    if (!verifyJson(member.signPub, signed, inner.sig)) {
      this.#ctx.log.warn("dropping a message with a bad signature", { from: member.handle });
      this.#ack(frame.id);
      return;
    }
    try {
      if (inner.kind === "envelope")
        this.onInbound?.({ kind: "envelope", envelope: inner.envelope, from: member });
      else {
        // Its device has our frame, so the relay can no longer drop it.
        this.#ctx.store.run(
          "DELETE FROM sent_frames WHERE message_id = ? AND handle = ?",
          inner.messageId,
          member.handle,
        );
        this.onInbound?.({
          kind: "receipt",
          messageId: inner.messageId,
          to: inner.to,
          state: inner.state,
          ...(inner.note ? { note: inner.note } : {}),
          from: member,
        });
      }
    } catch (error) {
      // A message we can never take is dropped; anything else stays at the relay for a retry.
      const lasting =
        error instanceof AgentLinkError || (error as Error | undefined)?.name === "ZodError";
      this.#ctx.log.warn("inbound handling failed", { error: String(error), dropped: lasting });
      if (!lasting) return;
    }
    this.#ack(frame.id);
  }

  /** Acks go out in batches (up to 500 ids a frame). */
  #ack(id: string): void {
    this.#acks.push(id);
    if (this.#acks.length >= 500) this.#flushAcks();
    else this.#ackTimer ??= setTimeout(() => this.#flushAcks(), 50);
  }

  #flushAcks(): void {
    clearTimeout(this.#ackTimer);
    this.#ackTimer = undefined;
    const ids = this.#acks.splice(0, 500);
    if (ids.length && this.#ws?.readyState === WebSocket.OPEN)
      this.#ws.send(JSON.stringify({ t: "ack", ids }));
    if (this.#acks.length) this.#flushAcks();
  }

  /** Seals a signed payload to every device of `handle`; returns how many devices it went to. */
  sendTo(
    handle: string,
    payload:
      | Omit<Extract<Sealable, { kind: "envelope" }>, "sig">
      | Omit<Extract<Sealable, { kind: "receipt" }>, "sig">,
  ): number {
    const targets = this.members().filter((m) => m.handle === handle && !m.self);
    const sig = signJson(this.#keys, payload);
    const body = Buffer.from(JSON.stringify({ ...payload, sig }));
    const messageId =
      payload.kind === "envelope"
        ? String((payload.envelope as { messageId?: string }).messageId ?? "")
        : "";
    for (const m of targets) {
      const blob = seal(m.boxPub, body, aad(this.#team.teamId, this.#keys.deviceId, m.deviceId));
      this.#outbox.add(
        { t: "send", id: ulid(), to: m.deviceId, blob },
        messageId ? { messageId, handle } : undefined,
      );
    }
    return targets.length;
  }

  #presenceTimer: NodeJS.Timeout | undefined;

  /** Shares this device's agent list with the team (encrypted with the team key). */
  publishPresence(): void {
    if (this.#presenceTimer) return;
    this.#presenceTimer = setTimeout(() => {
      this.#presenceTimer = undefined;
      if (!this.#ready || !this.presenceSource) return;
      const box = sealPresence(this.#team.teamKey, this.#keys.deviceId, this.presenceSource());
      this.#ws?.send(JSON.stringify({ t: "presence", box }));
    }, 300);
    this.#presenceTimer.unref();
  }

  /** Sends a frame that the relay answers with ok/error carrying `ref`, and waits for that answer. */
  async #request(frame: Record<string, unknown>, refField: "id" | "ref"): Promise<void> {
    if (!this.#ready) throw new Error("not connected to the relay");
    const ref = randomToken(12);
    const done = new Promise<ServerFrame>((resolve) => {
      this.#waiters.set(`ref:${ref}`, resolve);
      setTimeout(
        () => resolve({ t: "error", code: "timeout", message: "relay did not answer" }),
        10_000,
      ).unref();
    });
    this.#ws?.send(JSON.stringify({ ...frame, [refField]: ref }));
    const res = await done;
    this.#waiters.delete(`ref:${ref}`);
    if (res.t === "error") throw new Error(res.message);
  }

  async invite(uses: number, ttlMs: number): Promise<string> {
    const token = randomToken(24);
    await this.#request(
      {
        t: "invite",
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + ttlMs).toISOString(),
        uses,
      },
      "id",
    );
    return token;
  }

  /** Stores a sealed invite under a short code's id on the relay (fetchable once). */
  async putCode(id: string, box: { nonce: string; ct: string }, expiresAt: string): Promise<void> {
    await this.#request({ t: "code_put", id, box, expiresAt }, "ref");
  }

  removeSelf(): void {
    if (this.#ws?.readyState === WebSocket.OPEN)
      this.#ws.send(JSON.stringify({ t: "remove", deviceId: this.#keys.deviceId }));
  }
}
