import { deviceIdOf, fingerprint, teamMacOk } from "../../core/crypto.ts";
import { safeField } from "../../core/sanitize.ts";
import type { SignedMember } from "../../relay/protocol.ts";
import type { DaemonContext } from "../context.ts";
import type { TeamState } from "../team.ts";
import { openPresence } from "./frames.ts";
import { type RemoteAgent, type RemoteMember, sanitizeRemoteAgent } from "./remote.ts";

/** The team as this device knows it: verified roster (kept in the store), presence, who is online. */
export class RemoteDirectory {
  readonly #ctx: DaemonContext;
  readonly #team: TeamState;
  readonly #selfId: string;
  readonly #members = new Map<string, RemoteMember>();
  readonly #presence = new Map<
    string,
    { handle: string; agents: RemoteAgent[]; at: string; host?: string }
  >();
  readonly #online = new Set<string>();

  constructor(ctx: DaemonContext, team: TeamState, selfId: string) {
    this.#ctx = ctx;
    this.#team = team;
    this.#selfId = selfId;
    for (const row of ctx.store.all<{
      device_id: string;
      handle: string;
      sign_pub: string;
      box_pub: string;
      device_name: string | null;
    }>("SELECT * FROM members")) {
      this.#members.set(row.device_id, {
        handle: row.handle,
        deviceId: row.device_id,
        signPub: row.sign_pub,
        boxPub: row.box_pub,
        ...(row.device_name ? { deviceName: row.device_name } : {}),
        fingerprint: fingerprint(row.sign_pub),
        online: false,
        self: row.device_id === selfId,
      });
    }
  }

  get(deviceId: string): RemoteMember | undefined {
    return this.#members.get(deviceId);
  }

  has(deviceId: string): boolean {
    return this.#members.has(deviceId);
  }

  /** Every known device; this one counts as online while `selfOnline`. */
  members(selfOnline: boolean): RemoteMember[] {
    return [...this.#members.values()].map((m) => ({
      ...m,
      online: m.self ? selfOnline : this.#online.has(m.deviceId),
    }));
  }

  /** Host name a device last reported, falling back to the name in its member record. */
  hostOf(deviceId: string): string | undefined {
    return this.#presence.get(deviceId)?.host ?? this.#members.get(deviceId)?.deviceName;
  }

  remoteAgents(): RemoteAgent[] {
    const out: RemoteAgent[] = [];
    for (const [deviceId, p] of this.#presence) {
      if (deviceId === this.#selfId) continue;
      const online = this.#online.has(deviceId);
      for (const a of p.agents) out.push({ ...a, state: online ? a.state : "offline" });
    }
    return out;
  }

  setOnline(deviceId: string, online: boolean): void {
    if (online) this.#online.add(deviceId);
    else this.#online.delete(deviceId);
  }

  clearOnline(): void {
    this.#online.clear();
  }

  /** Takes a device's presence; false if the device is unknown. Throws if it does not decrypt. */
  setPresence(deviceId: string, box: { nonce: string; ct: string }, at: string): boolean {
    const member = this.#members.get(deviceId);
    if (!member) return false;
    const p = openPresence(this.#team.teamKey, deviceId, box);
    const host = safeField(p.host, 64) ?? undefined;
    const meta = { member: member.handle, deviceId, at, host };
    this.#presence.set(deviceId, {
      handle: member.handle,
      at,
      ...(host ? { host } : {}),
      agents: (Array.isArray(p.agents) ? p.agents : [])
        .slice(0, 100)
        .map((a) => sanitizeRemoteAgent(a, meta))
        .filter((a): a is RemoteAgent => !!a),
    });
    return true;
  }

  /** Replaces the roster with the relay's, keeping only entries the team key vouches for. */
  setRoster(roster: SignedMember[]): void {
    const seen = new Set<string>();
    for (const { record, mac } of roster) {
      if (
        record.teamId !== this.#team.teamId ||
        record.deviceId !== deviceIdOf(record.signPub) ||
        !teamMacOk(this.#team.teamKey, record, mac)
      ) {
        this.#ctx.log.warn("ignoring roster entry with a bad team MAC", {
          deviceId: record.deviceId,
        });
        continue;
      }
      const known = this.#members.get(record.deviceId);
      if (known && (known.signPub !== record.signPub || known.boxPub !== record.boxPub)) {
        this.#ctx.log.warn("refusing changed keys for a known device", {
          deviceId: record.deviceId,
        });
        continue;
      }
      seen.add(record.deviceId);
      if (!known) {
        this.#ctx.store.run(
          "INSERT OR IGNORE INTO members (device_id, handle, sign_pub, box_pub, device_name, first_seen) VALUES (?, ?, ?, ?, ?, ?)",
          record.deviceId,
          record.handle,
          record.signPub,
          record.boxPub,
          record.deviceName ?? null,
          new Date().toISOString(),
        );
      }
      this.#members.set(record.deviceId, {
        handle: record.handle,
        deviceId: record.deviceId,
        signPub: record.signPub,
        boxPub: record.boxPub,
        ...(record.deviceName ? { deviceName: record.deviceName } : {}),
        fingerprint: fingerprint(record.signPub),
        online: false,
        self: record.deviceId === this.#selfId,
      });
    }
    for (const id of [...this.#members.keys()]) {
      if (!seen.has(id)) {
        this.#members.delete(id);
        this.#presence.delete(id);
        this.#ctx.store.run("DELETE FROM members WHERE device_id = ?", id);
      }
    }
  }
}
