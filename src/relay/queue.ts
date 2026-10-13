import { ulid } from "../core/ids.ts";
import { type Authed, type Conn, type FrameOf, type Hub, peersOf, send } from "./hub.ts";
import {
  MAX_DROPPED_PER_DEVICE,
  MAX_QUEUE_BYTES_PER_DEVICE,
  MAX_QUEUE_BYTES_PER_TEAM,
  MAX_QUEUE_PER_DEVICE,
  RATE_PER_MINUTE,
  REPLAYS_PER_MINUTE,
} from "./limits.ts";

export function sendDropped(c: Conn, ids: string[], reason: "removed" | "expired"): void {
  for (let i = 0; i < ids.length; i += 500)
    send(c, { t: "dropped", ids: ids.slice(i, i + 500), reason });
}

// Queued messages dropped unread are reported to their senders by their own frame ids:
// metadata the relay holds anyway. Reports are always stored and only the sender's
// dropped_ack removes them — one sent to a live socket may still die on the wire.
export function reportDropped(
  hub: Hub,
  teamId: string,
  rows: { from_device: string; frame_id: string | null }[],
  reason: "removed" | "expired",
): void {
  const bySender = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.frame_id) continue;
    const ids = bySender.get(r.from_device) ?? [];
    ids.push(r.frame_id);
    bySender.set(r.from_device, ids);
  }
  const now = new Date().toISOString();
  for (const [device, ids] of bySender) {
    for (const id of ids)
      hub.store.run(
        "INSERT INTO dropped (team_id, device_id, frame_id, reason, at) VALUES (?, ?, ?, ?, ?)",
        teamId,
        device,
        id,
        reason,
        now,
      );
    hub.store.run(
      `DELETE FROM dropped WHERE rowid IN (SELECT rowid FROM dropped WHERE team_id = ? AND device_id = ?
         ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)`,
      teamId,
      device,
      MAX_DROPPED_PER_DEVICE,
    );
    for (const p of peersOf(hub, teamId).filter((p) => p.deviceId === device))
      sendDropped(p, ids, reason);
  }
}

// Queued messages go out in pages of 500, oldest first, continuing after the last one sent
// (a cursor), so messages the device does not ack (sender not in its roster yet) cannot hold up
// the rest; they stay queued for the next connection. The next page follows when the device has
// acked most of the current one, or after 30 seconds. Messages that also went out live while a
// device catches up may be sent twice; daemons drop duplicates by message id. Ordering uses the
// relay's clock: if it jumps backwards, a message may wait for the device's next connection.
export function flushQueue(hub: Hub, c: Conn): void {
  clearTimeout(c.pageTimer);
  const after = c.cursor ?? { at: "", id: "" };
  const rows = hub.store.q<{ id: string; from_device: string; blob: string; at: string }>(
    `SELECT id, from_device, blob, at FROM queue WHERE team_id = ? AND to_device = ?
       AND (at > ? OR (at = ? AND id > ?)) ORDER BY at, id LIMIT 500`,
    c.teamId as string,
    c.deviceId as string,
    after.at,
    after.at,
    after.id,
  );
  const last = rows[rows.length - 1];
  if (last) c.cursor = { at: last.at, id: last.id };
  c.inFlight = rows.length >= 500 ? new Set(rows.map((r) => r.id)) : undefined;
  c.pageSize = rows.length;
  for (const r of rows)
    send(c, { t: "msg", id: r.id, from: r.from_device, blob: JSON.parse(r.blob), at: r.at });
  if (c.inFlight) {
    c.pageTimer = setTimeout(() => {
      if (c.ws.readyState === c.ws.OPEN) flushQueue(hub, c);
    }, hub.opts.pageStallMs ?? 30_000);
    c.pageTimer.unref();
  }
}

export function handleSend(hub: Hub, c: Authed, frame: FrameOf<"send">, now: string) {
  const { store } = hub;
  const teamId = c.teamId;
  if (++c.sentThisMinute > (hub.opts.sendsPerWindow ?? RATE_PER_MINUTE)) {
    return send(c, { t: "error", code: "rate", message: "rate limited", ref: frame.id });
  }
  if (
    !store.one(
      "SELECT 1 FROM devices WHERE team_id = ? AND device_id = ? AND removed_at IS NULL",
      teamId,
      frame.to,
    )
  ) {
    return send(c, {
      t: "error",
      code: "unknown_device",
      message: "recipient is not in this team",
      ref: frame.id,
    });
  }
  const queued =
    store.one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM queue WHERE team_id = ? AND to_device = ?",
      teamId,
      frame.to,
    )?.n ?? 0;
  const queuedBytes =
    store.one<{ b: number | null }>(
      "SELECT SUM(bytes) AS b FROM queue WHERE team_id = ? AND to_device = ?",
      teamId,
      frame.to,
    )?.b ?? 0;
  const teamBytes =
    store.one<{ b: number | null }>("SELECT SUM(bytes) AS b FROM queue WHERE team_id = ?", teamId)
      ?.b ?? 0;
  if (
    queued >= MAX_QUEUE_PER_DEVICE ||
    queuedBytes >= MAX_QUEUE_BYTES_PER_DEVICE ||
    teamBytes >= MAX_QUEUE_BYTES_PER_TEAM
  ) {
    return send(c, {
      t: "error",
      code: "full",
      message: "recipient queue is full",
      ref: frame.id,
    });
  }
  const id = ulid();
  const blob = JSON.stringify(frame.blob);
  store.run(
    "INSERT INTO queue (id, team_id, to_device, from_device, blob, bytes, at, frame_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    teamId,
    frame.to,
    c.deviceId,
    blob,
    blob.length,
    now,
    frame.id,
  );
  const targets = peersOf(hub, teamId).filter((p) => p.deviceId === frame.to);
  for (const t of targets) send(t, { t: "msg", id, from: c.deviceId, blob: frame.blob, at: now });
  return send(c, { t: "sent", id: frame.id, queued: targets.length === 0 });
}

export function handleAck(hub: Hub, c: Authed, frame: FrameOf<"ack">): void {
  for (const id of frame.ids) {
    hub.store.run(
      "DELETE FROM queue WHERE id = ? AND team_id = ? AND to_device = ?",
      id,
      c.teamId,
      c.deviceId,
    );
    c.inFlight?.delete(id);
  }
  // Next page of a long backlog once (nearly) all of this one is acked.
  if (c.inFlight && c.inFlight.size <= Math.floor((c.pageSize ?? 0) / 10)) flushQueue(hub, c);
}

export function handleDroppedAck(hub: Hub, c: Authed, frame: FrameOf<"dropped_ack">): void {
  for (const id of frame.ids)
    hub.store.run(
      "DELETE FROM dropped WHERE team_id = ? AND device_id = ? AND frame_id = ?",
      c.teamId,
      c.deviceId,
      id,
    );
}

export function handleReplay(hub: Hub, c: Authed, frame: FrameOf<"replay">) {
  c.replaysThisMinute += frame.ids.length;
  if (c.replaysThisMinute > REPLAYS_PER_MINUTE)
    return send(c, { t: "error", code: "rate", message: "too many replays; slow down" });
  for (const id of frame.ids) {
    const r = hub.store.one<{ from_device: string; blob: string; at: string }>(
      "SELECT from_device, blob, at FROM queue WHERE id = ? AND team_id = ? AND to_device = ?",
      id,
      c.teamId,
      c.deviceId,
    );
    if (r) send(c, { t: "msg", id, from: r.from_device, blob: JSON.parse(r.blob), at: r.at });
  }
}
