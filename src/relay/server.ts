import { createServer, type Server } from "node:http";
import { WebSocketServer } from "ws";
import { VERSION } from "../version.ts";
import { handleFrame } from "./dispatch.ts";
import { type Conn, type Hub, peersOf, type RelayOptions, send } from "./hub.ts";
import {
  ACKS_PER_MINUTE,
  BYTES_PER_MINUTE,
  clientAddress,
  createBudget,
  FRAMES_PER_MINUTE,
  QUEUE_TTL_MS,
  resetWindow,
} from "./limits.ts";
import { CLOCK_SKEW_MS, type ClientFrame, ClientFrameSchema, MAX_FRAME_BYTES } from "./protocol.ts";
import { reportDropped } from "./queue.ts";
import { RelayStore } from "./store.ts";

export type { RelayOptions } from "./hub.ts";
export { rateKey } from "./limits.ts";

export interface RunningRelay {
  url: string;
  port: number;
  close(): Promise<void>;
}

/** Self-hostable store-and-forward relay for sealed agentlink traffic. */
export async function startRelay(opts: RelayOptions): Promise<RunningRelay> {
  const store = new RelayStore(opts.dataDir);
  const log = opts.logger;
  const conns = new Set<Conn>();
  const hub: Hub = { opts, log, store, conns, budget: createBudget() };

  const http: Server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ ok: true, relay: "agentlink", version: VERSION, connections: conns.size }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("agentlink relay: connect with a WebSocket client (agentlink team join)\n");
  });
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_FRAME_BYTES });
  wss.on("connection", (ws, req) => {
    const c: Conn = {
      ws,
      sentThisMinute: 0,
      minute: 0,
      framesThisMinute: 0,
      acksThisMinute: 0,
      replaysThisMinute: 0,
      bytesThisMinute: 0,
      codeTries: 0,
      ip: clientAddress(req),
    };
    conns.add(c);
    ws.on("message", (data) => {
      resetWindow(c, opts.rateWindowMs ?? 60_000);
      c.bytesThisMinute += (data as Buffer).length ?? 0;
      let frame: ClientFrame | undefined;
      let bad: unknown;
      if (c.bytesThisMinute <= BYTES_PER_MINUTE) {
        try {
          frame = ClientFrameSchema.parse(JSON.parse(String(data)));
        } catch (error) {
          bad = error;
        }
      }
      // Acks are budgeted by id (catching up on a backlog takes many), other frames by count.
      if (frame?.t === "ack" || frame?.t === "dropped_ack") c.acksThisMinute += frame.ids.length;
      else c.framesThisMinute++;
      const over =
        c.bytesThisMinute > BYTES_PER_MINUTE ||
        (frame?.t === "ack" || frame?.t === "dropped_ack"
          ? c.acksThisMinute > ACKS_PER_MINUTE
          : c.framesThisMinute > FRAMES_PER_MINUTE);
      if (over) {
        const ref = frame?.t === "send" ? { ref: frame.id } : {};
        send(c, { t: "error", code: "rate", message: "too many frames; slow down", ...ref });
        if (frame?.t === "ack" || frame?.t === "dropped_ack") c.framesThisMinute++;
        if (c.framesThisMinute > FRAMES_PER_MINUTE * 2) ws.close(4008, "rate limited");
        return;
      }
      if (!frame) {
        return send(c, {
          t: "error",
          code: "invalid",
          message: `bad frame: ${String((bad as Error).message).slice(0, 200)}`,
        });
      }
      try {
        handleFrame(hub, c, frame);
      } catch (error) {
        log.error("relay frame failed", { error: String(error) });
        send(c, { t: "error", code: "internal", message: "relay error" });
      }
    });
    ws.on("close", () => {
      clearTimeout(c.pageTimer);
      conns.delete(c);
      if (
        c.teamId &&
        c.deviceId &&
        !peersOf(hub, c.teamId).some((p) => p.deviceId === c.deviceId)
      ) {
        for (const p of peersOf(hub, c.teamId))
          send(p, { t: "online", deviceId: c.deviceId, online: false });
      }
    });
    ws.on("error", () => ws.close());
  });

  const gc = setInterval(() => {
    const cutoff = new Date(Date.now() - QUEUE_TTL_MS).toISOString();
    const expired = store.q<{ team_id: string; from_device: string; frame_id: string | null }>(
      "SELECT team_id, from_device, frame_id FROM queue WHERE at < ?",
      cutoff,
    );
    for (const teamId of new Set(expired.map((r) => r.team_id)))
      reportDropped(
        hub,
        teamId,
        expired.filter((r) => r.team_id === teamId),
        "expired",
      );
    store.run("DELETE FROM queue WHERE at < ?", cutoff);
    store.run("DELETE FROM dropped WHERE at < ?", cutoff);
    store.run("DELETE FROM seen_nonces WHERE at < ?", Date.now() - 2 * CLOCK_SKEW_MS);
    store.run("DELETE FROM codes WHERE expires_at < ?", new Date().toISOString());
  }, 60_000);
  gc.unref();

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(opts.port ?? 7700, opts.host ?? "127.0.0.1", () => resolve());
  });
  const address = http.address();
  const port = typeof address === "object" && address ? address.port : (opts.port ?? 7700);
  const allInterfaces = !opts.host || opts.host === "0.0.0.0" || opts.host === "::";
  const url = `ws://${allInterfaces ? "127.0.0.1" : opts.host}:${port}`;
  log.info(
    `agentlink relay listening on ${allInterfaces ? `port ${port} on all interfaces` : url}`,
  );
  return {
    url,
    port,
    close: () =>
      new Promise((resolve) => {
        clearInterval(gc);
        for (const c of conns) c.ws.terminate();
        wss.close(() =>
          http.close(() => {
            store.close();
            resolve();
          }),
        );
      }),
  };
}
