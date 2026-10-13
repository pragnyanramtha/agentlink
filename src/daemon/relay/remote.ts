import { NAME_RE } from "../../core/addr.ts";
import { LIMITS } from "../../core/identity.ts";
import { safeField } from "../../core/sanitize.ts";

export interface RemoteMember {
  handle: string;
  deviceId: string;
  signPub: string;
  boxPub: string;
  deviceName?: string;
  fingerprint: string;
  online: boolean;
  self: boolean;
}

export interface RemoteAgent {
  member: string;
  deviceId: string;
  name: string;
  tool: string;
  state: string;
  repo?: string | null;
  branch?: string | null;
  status?: string | null;
  stateAt?: string;
  /** How messages reach it on its own machine, e.g. "wake,mid-turn". */
  reach?: string;
  /** Host name of the machine it runs on. */
  host?: string;
  /** Short session tag (a hash of host, tool and session id on its own machine). */
  sid?: string;
  /** Names it had before a rename (still accepted as addresses). */
  aliases?: string[];
  /** Claims for display and addressing: active model, session title, project (repo name). */
  model?: string | null;
  title?: string | null;
  project?: string | null;
  at: string;
}

/** Presence comes from another machine: keep only well-formed, bounded, printable fields. */
export function sanitizeRemoteAgent(
  raw: unknown,
  meta: { member: string; deviceId: string; at: string; host?: string | undefined },
): RemoteAgent | undefined {
  const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (typeof a.name !== "string" || !NAME_RE.test(a.name)) return undefined;
  const reach = safeField(a.reach, 40);
  return {
    name: a.name,
    tool: safeField(a.tool, 32) ?? "unknown",
    state:
      typeof a.state === "string" && ["busy", "idle", "offline", "stale"].includes(a.state)
        ? a.state
        : "offline",
    repo: safeField(a.repo, 200),
    branch: safeField(a.branch, 100),
    status: safeField(a.status, 200),
    model: safeField(a.model, LIMITS.model),
    title: safeField(a.title, LIMITS.title),
    project: safeField(a.project, LIMITS.project),
    ...(typeof a.stateAt === "string" ? { stateAt: a.stateAt.slice(0, 40) } : {}),
    ...(reach ? { reach } : {}),
    ...(typeof a.sid === "string" && /^[a-z0-9]{1,8}$/.test(a.sid) ? { sid: a.sid } : {}),
    ...(Array.isArray(a.aliases)
      ? {
          aliases: (a.aliases as unknown[])
            .filter((x): x is string => typeof x === "string" && NAME_RE.test(x))
            .slice(0, 5),
        }
      : {}),
    member: meta.member,
    deviceId: meta.deviceId,
    at: meta.at,
    ...(meta.host ? { host: meta.host } : {}),
  };
}

export type Inbound =
  | { kind: "envelope"; envelope: unknown; from: RemoteMember }
  | {
      kind: "receipt";
      messageId: string;
      to: string;
      state: string;
      note?: string;
      from: RemoteMember;
    };
