import { createHash, timingSafeEqual } from "node:crypto";
import { deviceIdOf, sha256, verifyJson } from "../core/crypto.ts";
import {
  type Authed,
  broadcastRoster,
  type Conn,
  type FrameOf,
  type Hub,
  peersOf,
  send,
} from "./hub.ts";
import { MAX_DEVICES_PER_TEAM, MAX_TEAMS, rateKey, TEAMS_PER_IP_PER_HOUR } from "./limits.ts";
import { authPayload, CLOCK_SKEW_MS, type ClientFrame, type SignedMember } from "./protocol.ts";
import { flushQueue, reportDropped, sendDropped } from "./queue.ts";

/** Constant-time comparison of two secrets of any length. */
function sameSecret(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function verifySigned(
  hub: Hub,
  frame: ClientFrame & { ts: number; nonce: string; sig: string },
  signPub: string,
): string | undefined {
  if (Math.abs(Date.now() - frame.ts) > CLOCK_SKEW_MS) return "clock skew too large";
  if (hub.store.one("SELECT 1 FROM seen_nonces WHERE nonce = ?", frame.nonce))
    return "replayed nonce";
  if (!verifyJson(signPub, authPayload(frame as never), frame.sig)) return "bad signature";
  hub.store.run("INSERT INTO seen_nonces (nonce, at) VALUES (?, ?)", frame.nonce, Date.now());
  return undefined;
}

export function isAdmin(hub: Hub, teamId: string, deviceId: string): boolean {
  return !!hub.store.one(
    "SELECT 1 FROM devices WHERE team_id = ? AND device_id = ? AND admin = 1 AND removed_at IS NULL",
    teamId,
    deviceId,
  );
}

function welcome(hub: Hub, c: Conn) {
  const { store } = hub;
  const teamId = c.teamId as string;
  // One live connection per device: a newer one replaces the old (e.g. a restarted daemon).
  for (const other of hub.conns) {
    if (other !== c && other.teamId === teamId && other.deviceId === c.deviceId) {
      other.teamId = undefined;
      other.ws.close(4000, "replaced by a newer connection");
    }
  }
  const online = [...new Set(peersOf(hub, teamId).map((p) => p.deviceId as string))].filter(
    (d) => d !== c.deviceId,
  );
  send(c, {
    t: "welcome",
    teamId,
    deviceId: c.deviceId as string,
    ...store.roster(teamId),
    online,
  });
  for (const p of store.q<{ device_id: string; box: string; at: string }>(
    "SELECT device_id, box, at FROM presence WHERE team_id = ? AND device_id != ?",
    teamId,
    c.deviceId as string,
  )) {
    send(c, { t: "presence", deviceId: p.device_id, box: JSON.parse(p.box), at: p.at });
  }
  for (const other of peersOf(hub, teamId)) {
    if (other !== c) {
      send(other, { t: "online", deviceId: c.deviceId as string, online: true });
      send(c, { t: "online", deviceId: other.deviceId as string, online: true });
    }
  }
  // Unacked drop reports go out again at every welcome; dropped_ack deletes them.
  for (const reason of ["removed", "expired"] as const) {
    const ids = store
      .q<{ frame_id: string }>(
        "SELECT frame_id FROM dropped WHERE team_id = ? AND device_id = ? AND reason = ? ORDER BY at, rowid",
        teamId,
        c.deviceId as string,
        reason,
      )
      .map((r) => r.frame_id);
    sendDropped(c, ids, reason);
  }
  flushQueue(hub, c);
}

export function handleHello(hub: Hub, c: Conn, frame: FrameOf<"hello">) {
  const dev = hub.store.one<{ sign_pub: string }>(
    "SELECT sign_pub FROM devices WHERE team_id = ? AND device_id = ? AND removed_at IS NULL",
    frame.teamId,
    frame.deviceId,
  );
  if (!dev)
    return send(c, {
      t: "error",
      code: "unknown_device",
      message: "device is not a member of this team",
    });
  const bad = verifySigned(hub, frame, dev.sign_pub);
  if (bad) return send(c, { t: "error", code: "auth", message: bad });
  c.teamId = frame.teamId;
  c.deviceId = frame.deviceId;
  return welcome(hub, c);
}

export function handleCreateOrJoin(
  hub: Hub,
  c: Conn,
  frame: FrameOf<"create" | "join">,
  now: string,
) {
  const { store, opts } = hub;
  if (frame.device.deviceId !== deviceIdOf(frame.device.signPub)) {
    return send(c, {
      t: "error",
      code: "invalid",
      message: "device id does not match its signing key",
    });
  }
  const existing = store.one<{ sign_pub: string }>(
    "SELECT sign_pub FROM devices WHERE team_id = ? AND device_id = ?",
    frame.teamId,
    frame.device.deviceId,
  );
  if (existing && existing.sign_pub !== frame.device.signPub) {
    return send(c, {
      t: "error",
      code: "invalid",
      message: "that device id belongs to another key",
    });
  }
  if (
    frame.member.record.deviceId !== frame.device.deviceId ||
    frame.member.record.signPub !== frame.device.signPub
  ) {
    return send(c, {
      t: "error",
      code: "invalid",
      message: "member record does not match device",
    });
  }
  const bad = verifySigned(hub, frame, frame.device.signPub);
  if (bad) return send(c, { t: "error", code: "auth", message: bad });
  if (frame.t === "create") {
    if (opts.createToken && !sameSecret(frame.createToken ?? "", opts.createToken)) {
      return send(c, {
        t: "error",
        code: "auth",
        message: "this relay needs a create token to start a team (team create --create-token)",
      });
    }
    if (!hub.budget(`create:${rateKey(c.ip)}`, TEAMS_PER_IP_PER_HOUR, 3600_000)) {
      return send(c, {
        t: "error",
        code: "rate",
        message: "too many new teams from your address; try again later",
      });
    }
    if ((store.one<{ n: number }>("SELECT COUNT(*) AS n FROM teams")?.n ?? 0) >= MAX_TEAMS) {
      return send(c, {
        t: "error",
        code: "full",
        message: "this relay is not accepting new teams",
      });
    }
    if (store.one("SELECT 1 FROM teams WHERE id = ?", frame.teamId)) {
      return send(c, { t: "error", code: "exists", message: "team already exists" });
    }
    store.run("INSERT INTO teams (id, created_at) VALUES (?, ?)", frame.teamId, now);
  } else {
    const inv = store.one<{ uses_left: number; expires_at: string }>(
      "SELECT uses_left, expires_at FROM invites WHERE team_id = ? AND token_hash = ?",
      frame.teamId,
      sha256(frame.token),
    );
    const members =
      store.one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM devices WHERE team_id = ? AND removed_at IS NULL",
        frame.teamId,
      )?.n ?? 0;
    if (members >= MAX_DEVICES_PER_TEAM) {
      return send(c, {
        t: "error",
        code: "full",
        message: `this team already has ${members} devices (the limit)`,
      });
    }
    if (!inv || inv.uses_left < 1 || inv.expires_at < now) {
      return send(c, {
        t: "error",
        code: "invite",
        message: "invite is invalid, used up or expired",
      });
    }
    const taken = store
      .q<{ member: string; device_id: string }>(
        "SELECT member, device_id FROM devices WHERE team_id = ? AND removed_at IS NULL",
        frame.teamId,
      )
      .some(
        (r) =>
          r.device_id !== frame.device.deviceId &&
          (JSON.parse(r.member) as SignedMember).record.handle === frame.member.record.handle,
      );
    if (taken) {
      return send(c, {
        t: "error",
        code: "handle_taken",
        message: `@${frame.member.record.handle} is already a member on another device; join with --handle <another name>`,
      });
    }
    store.run(
      "UPDATE invites SET uses_left = uses_left - 1 WHERE team_id = ? AND token_hash = ?",
      frame.teamId,
      sha256(frame.token),
    );
  }
  store.run(
    `INSERT INTO devices (team_id, device_id, sign_pub, member, admin, joined_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(team_id, device_id) DO UPDATE SET member = excluded.member, removed_at = NULL`,
    frame.teamId,
    frame.device.deviceId,
    frame.device.signPub,
    JSON.stringify(frame.member),
    frame.t === "create" ? 1 : 0,
    now,
  );
  c.teamId = frame.teamId;
  c.deviceId = frame.device.deviceId;
  hub.log.info(
    `${frame.t}: ${frame.member.record.handle} (${frame.device.deviceId}) in ${frame.teamId}`,
  );
  welcome(hub, c);
  return broadcastRoster(hub, frame.teamId);
}

export function handleRemove(hub: Hub, c: Authed, frame: FrameOf<"remove">, now: string) {
  const { store } = hub;
  const teamId = c.teamId;
  if (!isAdmin(hub, teamId, c.deviceId) && frame.deviceId !== c.deviceId) {
    return send(c, {
      t: "error",
      code: "forbidden",
      message: "only admins can remove other devices",
    });
  }
  store.run(
    "UPDATE devices SET removed_at = ? WHERE team_id = ? AND device_id = ?",
    now,
    teamId,
    frame.deviceId,
  );
  reportDropped(
    hub,
    teamId,
    store.q(
      "SELECT from_device, frame_id FROM queue WHERE team_id = ? AND to_device = ?",
      teamId,
      frame.deviceId,
    ),
    "removed",
  );
  store.run("DELETE FROM queue WHERE team_id = ? AND to_device = ?", teamId, frame.deviceId);
  for (const p of peersOf(hub, teamId))
    if (p.deviceId === frame.deviceId) p.ws.close(4001, "removed");
  send(c, { t: "ok", op: "remove" });
  return broadcastRoster(hub, teamId);
}
