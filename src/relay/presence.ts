import { type Authed, type FrameOf, type Hub, peersOf, send } from "./hub.ts";
import { MAX_PRESENCE_BYTES } from "./limits.ts";

export function handlePresence(hub: Hub, c: Authed, frame: FrameOf<"presence">, now: string) {
  if (frame.box.ct.length > MAX_PRESENCE_BYTES) {
    return send(c, { t: "error", code: "too_large", message: "presence is too large" });
  }
  hub.store.run(
    "INSERT INTO presence (team_id, device_id, box, at) VALUES (?, ?, ?, ?) ON CONFLICT(team_id, device_id) DO UPDATE SET box = excluded.box, at = excluded.at",
    c.teamId,
    c.deviceId,
    JSON.stringify(frame.box),
    now,
  );
  for (const p of peersOf(hub, c.teamId)) {
    if (p !== c) send(p, { t: "presence", deviceId: c.deviceId, box: frame.box, at: now });
  }
}
