import { hostname } from "node:os";
import {
  type DeviceKeys,
  publicPart,
  randomToken,
  signJson,
  teamDecrypt,
  teamEncrypt,
  teamMac,
} from "../../core/crypto.ts";
import { authPayload, type MemberRecord, type SignedMember } from "../../relay/protocol.ts";
import type { TeamState } from "../team.ts";

export type Mode =
  | { kind: "hello" }
  | { kind: "create"; createToken?: string }
  | { kind: "join"; token: string };

export const aad = (teamId: string, from: string, to: string) =>
  `agentlink/v1|${teamId}|${from}|${to}`;

function memberRecord(team: TeamState, keys: DeviceKeys): SignedMember {
  const record: MemberRecord = {
    teamId: team.teamId,
    handle: team.handle,
    deviceId: keys.deviceId,
    signPub: keys.signPub,
    boxPub: keys.boxPub,
    deviceName: hostname().slice(0, 64),
    joinedAt: team.joinedAt,
  };
  return { record, mac: teamMac(team.teamKey, record) };
}

/** A signed hello: authenticates this device to the relay as a member of `teamId`. */
export function helloFrame(teamId: string, keys: DeviceKeys): Record<string, unknown> {
  const frame = {
    t: "hello",
    teamId,
    ts: Date.now(),
    nonce: randomToken(12),
    deviceId: keys.deviceId,
  };
  return { ...frame, sig: signJson(keys, authPayload(frame)) };
}

/** The signed first frame of a connection: hello, or create / join with this device's member record. */
export function firstFrame(mode: Mode, team: TeamState, keys: DeviceKeys): Record<string, unknown> {
  if (mode.kind === "hello") return helloFrame(team.teamId, keys);
  const base = { teamId: team.teamId, ts: Date.now(), nonce: randomToken(12) };
  const frame: Record<string, unknown> =
    mode.kind === "create"
      ? { t: "create", ...base, device: publicPart(keys), member: memberRecord(team, keys) }
      : {
          t: "join",
          ...base,
          token: mode.token,
          device: publicPart(keys),
          member: memberRecord(team, keys),
        };
  const signed = { ...frame, sig: signJson(keys, authPayload(frame as never)) };
  return mode.kind === "create" && mode.createToken
    ? { ...signed, createToken: mode.createToken }
    : signed;
}

/** This device's agent list for the team, encrypted with the team key. */
export function sealPresence(
  teamKey: string,
  deviceId: string,
  agents: unknown[],
): { nonce: string; ct: string } {
  return teamEncrypt(
    teamKey,
    Buffer.from(JSON.stringify({ agents, host: hostname() })),
    `presence|${deviceId}`,
  );
}

/** Decrypts a device's presence (throws if it was not sealed with the team key for that device). */
export function openPresence(
  teamKey: string,
  deviceId: string,
  box: { nonce: string; ct: string },
): { agents?: unknown; host?: unknown } {
  return JSON.parse(teamDecrypt(teamKey, box, `presence|${deviceId}`).toString("utf8"));
}
