import { WebSocket } from "ws";
import type { DeviceKeys } from "../../core/crypto.ts";
import { type ServerFrame, ServerFrameSchema } from "../../relay/protocol.ts";
import type { DaemonContext } from "../context.ts";
import { helloFrame } from "./frames.ts";

/**
 * Says goodbye for a team this machine left while the relay was unreachable: connects with a
 * signed hello, sends `remove` for this device, and keeps retrying (backoff, and across daemon
 * restarts via the caller's record) until the relay says the device is gone — then `onDone`.
 */
export class LeaveClient {
  readonly #ctx: DaemonContext;
  readonly #leave: { relay: string; teamId: string; teamName?: string };
  readonly #keys: DeviceKeys;
  #ws: WebSocket | undefined;
  #stopped = false;
  #backoff = 1_000;
  /** The relay took the remove (or the device was already gone): the record can be deleted. */
  onDone?: () => void;
  /** Checked before sending remove (a re-join of this team makes the leave obsolete). */
  wanted?: () => boolean;

  constructor(
    ctx: DaemonContext,
    leave: { relay: string; teamId: string; teamName?: string },
    keys: DeviceKeys,
  ) {
    this.#ctx = ctx;
    this.#leave = leave;
    this.#keys = keys;
  }

  start(): void {
    this.#stopped = false;
    this.#connect();
  }

  stop(): void {
    this.#stopped = true;
    this.#ws?.close();
  }

  #connect(): void {
    if (this.#stopped) return;
    const ws = new WebSocket(this.#leave.relay, {
      handshakeTimeout: 10_000,
      maxPayload: 1024 * 1024,
    });
    this.#ws = ws;
    ws.on("open", () => ws.send(JSON.stringify(helloFrame(this.#leave.teamId, this.#keys))));
    ws.on("message", (data) => {
      if (ws !== this.#ws) return;
      let frame: ServerFrame;
      try {
        frame = ServerFrameSchema.parse(JSON.parse(String(data)));
      } catch {
        return;
      }
      if (frame.t === "welcome") {
        if (this.wanted && !this.wanted()) return this.#finish(); // re-joined meanwhile
        ws.send(JSON.stringify({ t: "remove", deviceId: this.#keys.deviceId }));
      } else if (frame.t === "ok" && frame.op === "remove") this.#finish();
      else if (frame.t === "error") frame.code === "unknown_device" ? this.#finish() : ws.close();
    });
    ws.on("close", (code) => {
      if (ws !== this.#ws || this.#stopped) return;
      if (code === 4001) return this.#finish(); // the relay removed this device
      setTimeout(() => this.#connect(), this.#backoff).unref();
      this.#backoff = Math.min(this.#backoff * 2, 30_000);
    });
    ws.on("error", () => undefined); // the close event follows
  }

  #finish(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#ctx.log.info("leave reached the relay", { team: this.#leave.teamName });
    this.#ws?.close();
    this.onDone?.();
  }
}
