import { type Authed, type Conn, type FrameOf, type Hub, send } from "./hub.ts";
import { rateKey } from "./limits.ts";
import { isAdmin } from "./membership.ts";

export function handleInvite(hub: Hub, c: Authed, frame: FrameOf<"invite">, now: string) {
  const teamId = c.teamId;
  const ref = frame.id ? { ref: frame.id } : {};
  if (!isAdmin(hub, teamId, c.deviceId))
    return send(c, {
      t: "error",
      code: "forbidden",
      message: "only team admins can invite",
      ...ref,
    });
  const open =
    hub.store.one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM invites WHERE team_id = ? AND expires_at > ? AND uses_left > 0",
      teamId,
      now,
    )?.n ?? 0;
  if (open >= 100) {
    return send(c, {
      t: "error",
      code: "full",
      message: "too many open invites for this team",
      ...ref,
    });
  }
  hub.store.run(
    "INSERT OR REPLACE INTO invites (team_id, token_hash, expires_at, uses_left, created_by) VALUES (?, ?, ?, ?, ?)",
    teamId,
    frame.tokenHash,
    frame.expiresAt,
    frame.uses,
    c.deviceId,
  );
  return send(c, { t: "ok", op: "invite", ...(frame.id ? { ref: frame.id } : {}) });
}

export function handleCodePut(hub: Hub, c: Authed, frame: FrameOf<"code_put">, now: string) {
  const teamId = c.teamId;
  const active = hub.store.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM codes WHERE team_id = ? AND expires_at > ?",
    teamId,
    now,
  )?.n;
  if ((active ?? 0) >= 20) {
    return send(c, {
      t: "error",
      code: "full",
      message: "too many open invite codes for this team",
      ...(frame.ref ? { ref: frame.ref } : {}),
    });
  }
  const maxExpiry = new Date(Date.now() + 24 * 3600_000).toISOString();
  hub.store.run(
    "INSERT OR REPLACE INTO codes (id, team_id, box, expires_at) VALUES (?, ?, ?, ?)",
    frame.id,
    teamId,
    JSON.stringify(frame.box),
    frame.expiresAt < maxExpiry ? frame.expiresAt : maxExpiry,
  );
  return send(c, { t: "ok", op: "code_put", ...(frame.ref ? { ref: frame.ref } : {}) });
}

export function handleCodeGet(hub: Hub, c: Conn, frame: FrameOf<"code_get">, now: string) {
  // Unauthenticated by design (the joiner has only the code): few tries per connection and IP.
  if (++c.codeTries > 5 || !hub.budget(`code:${rateKey(c.ip)}`, 20, 60_000)) {
    return send(c, {
      t: "error",
      code: "rate",
      message: "too many invite code attempts; wait a minute",
    });
  }
  const row = hub.store.one<{ box: string }>(
    "SELECT box FROM codes WHERE id = ? AND expires_at > ?",
    frame.id,
    now,
  );
  if (!row)
    return send(c, {
      t: "error",
      code: "invite",
      message: "no such invite code, or it expired or was used",
    });
  hub.store.run("DELETE FROM codes WHERE id = ?", frame.id);
  return send(c, { t: "code", box: JSON.parse(row.box) });
}
