import { type Authed, type Conn, type Hub, send } from "./hub.ts";
import { handleCodeGet, handleCodePut, handleInvite } from "./invites.ts";
import { handleCreateOrJoin, handleHello, handleRemove } from "./membership.ts";
import { handlePresence } from "./presence.ts";
import type { ClientFrame } from "./protocol.ts";
import { handleAck, handleDroppedAck, handleReplay, handleSend } from "./queue.ts";

/** Handles one validated client frame; everything past hello/create/join needs a team device. */
export function handleFrame(hub: Hub, c: Conn, frame: ClientFrame) {
  const now = new Date().toISOString();
  if (frame.t === "ping") return send(c, { t: "pong" });
  if (frame.t === "code_get") return handleCodeGet(hub, c, frame, now);
  if (frame.t === "hello") return handleHello(hub, c, frame);
  if (frame.t === "create" || frame.t === "join") return handleCreateOrJoin(hub, c, frame, now);
  if (!c.teamId || !c.deviceId)
    return send(c, { t: "error", code: "auth", message: "say hello first" });
  const authed = c as Authed;
  switch (frame.t) {
    case "invite":
      return handleInvite(hub, authed, frame, now);
    case "send":
      return handleSend(hub, authed, frame, now);
    case "code_put":
      return handleCodePut(hub, authed, frame, now);
    case "ack":
      return handleAck(hub, authed, frame);
    case "dropped_ack":
      return handleDroppedAck(hub, authed, frame);
    case "replay":
      return handleReplay(hub, authed, frame);
    case "presence":
      return handlePresence(hub, authed, frame, now);
    case "remove":
      return handleRemove(hub, authed, frame, now);
  }
}
