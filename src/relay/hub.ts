import { WebSocket } from "ws";
import type { Logger } from "../core/log.ts";
import type { Budget, Meter } from "./limits.ts";
import type { ClientFrame, ServerFrame } from "./protocol.ts";
import type { RelayStore } from "./store.ts";

export interface RelayOptions {
  dataDir: string;
  host?: string;
  port?: number;
  logger: Logger;
  /** If set, creating a team requires this token (keeps a public relay from being used by anyone). */
  createToken?: string;
  /** Send the next backlog page after this long even if the current one is not acked (tests). */
  pageStallMs?: number;
  /** Length of the rate-limit window (tests; the limits stay per window). */
  rateWindowMs?: number;
  /** Sends allowed per window (tests). */
  sendsPerWindow?: number;
}

export interface Conn extends Meter {
  ws: WebSocket;
  teamId?: string;
  deviceId?: string;
  codeTries: number;
  /** Queued messages sent on this connection and not acked yet (backlog paging). */
  inFlight?: Set<string>;
  pageSize?: number;
  /** Last queued message sent on this connection (backlog paging continues after it). */
  cursor?: { at: string; id: string };
  pageTimer?: ReturnType<typeof setTimeout>;
  /** Client address (from X-Forwarded-For when a local reverse proxy is in front). */
  ip: string;
}

/** A connection that said hello (or created / joined a team). */
export type Authed = Conn & { teamId: string; deviceId: string };

export type FrameOf<T extends ClientFrame["t"]> = Extract<ClientFrame, { t: T }>;

/** What every frame handler of a running relay shares. */
export interface Hub {
  opts: RelayOptions;
  log: Logger;
  store: RelayStore;
  conns: Set<Conn>;
  budget: Budget;
}

export function send(c: Conn, frame: ServerFrame): void {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(frame));
}

export function peersOf(hub: Hub, teamId: string): Conn[] {
  return [...hub.conns].filter((c) => c.teamId === teamId && c.deviceId);
}

export function broadcastRoster(hub: Hub, teamId: string): void {
  const r = hub.store.roster(teamId);
  for (const c of peersOf(hub, teamId)) send(c, { t: "roster", ...r });
}
