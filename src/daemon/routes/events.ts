import type { DaemonEvent } from "../events.ts";
import { type Route, type Services, STREAM } from "../http.ts";
import type { MessageRow } from "../types.ts";
import { PAUSED, type Views } from "./shared.ts";

export function eventRoutes(route: Route, s: Services, v: Views): void {
  const { ctx } = s;
  const { pausedFor, takesPart } = v;

  route("GET", "/v1/events", (req) => {
    req.res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    req.res.write(": connected\n\n");
    // Like the log: an agent sees only events about messages it sent or received.
    const visible = (event: DaemonEvent): boolean => {
      if (!req.agent || event.type === "agent" || event.type === "notice") return true;
      const id = event.type === "message" ? event.message.id : event.delivery.messageId;
      const message = ctx.store.get<MessageRow>("SELECT * FROM messages WHERE id = ?", String(id));
      return !!message && takesPart(req.agent, message);
    };
    const send = (event: DaemonEvent) => req.res.write(`data: ${JSON.stringify(event)}\n\n`);
    // While paused an agent gets one notice instead of mail events (again after a resume).
    let toldPaused = pausedFor(req);
    if (toldPaused) send({ type: "notice", level: "info", text: PAUSED });
    const unsubscribe = ctx.events.subscribe((event) => {
      if (event.type === "message" || event.type === "delivery") {
        if (pausedFor(req)) {
          if (!toldPaused) send({ type: "notice", level: "info", text: PAUSED });
          toldPaused = true;
          return;
        }
        toldPaused = false;
      }
      if (visible(event)) send(event);
    });
    const ping = setInterval(() => req.res.write(": ping\n\n"), 15_000);
    req.raw.on("close", () => {
      unsubscribe();
      clearInterval(ping);
    });
    return STREAM;
  });
}
