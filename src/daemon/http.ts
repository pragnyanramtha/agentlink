import type { IncomingMessage, ServerResponse } from "node:http";
import { forbidden, invalid } from "../core/errors.ts";
import type { Claims } from "./claims.ts";
import type { DaemonContext } from "./context.ts";
import type { OpenCodeBridge } from "./deliverers.ts";
import type { DeliveryEngine } from "./delivery.ts";
import type { Headless } from "./headless.ts";
import type { HookHandler } from "./hooks.ts";
import type { InboxTarget, Mailbox } from "./mailbox.ts";
import type { DesktopNotifier } from "./notify.ts";
import type { Registry } from "./registry.ts";
import type { TeamManager } from "./team-manager.ts";
import type { AgentRow, CallerInfo, Sender } from "./types.ts";
import type { UiServer } from "./ui-server.ts";

/**
 * Runs one request through the daemon's routes. With `as`, the caller is that in-process human
 * (the web UI) and the body is already parsed; it is never resolved to an agent.
 */
export type Dispatch = (
  raw: IncomingMessage,
  res: ServerResponse,
  url: URL,
  as?: { caller: CallerInfo; body: unknown },
) => Promise<void>;

export interface Services {
  ctx: DaemonContext;
  registry: Registry;
  mailbox: Mailbox;
  engine: DeliveryEngine;
  hooks: HookHandler;
  claims: Claims;
  opencode: OpenCodeBridge;
  team: TeamManager;
  notifier: DesktopNotifier;
  headless: Headless;
  ui?: UiServer;
  /** Tests only: take the caller's claimed process tree/TTY at face value. */
  trustClientCaller?: boolean;
}

export interface Req {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  caller: CallerInfo;
  agent?: AgentRow;
  signal: AbortSignal;
  raw: IncomingMessage;
  res: ServerResponse;
}

export type Handler = (req: Req) => unknown | Promise<unknown>;
export type Route = (method: string, pattern: string, handler: Handler) => void;
export const STREAM = Symbol("stream");

export async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 4 * 1024 * 1024) throw invalid("request body too large");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid("request body is not valid JSON");
  }
}

export function requireHuman(req: Req, needTty = true): void {
  if (req.agent) {
    throw forbidden(
      `only a person can do this, and this command runs inside the agent session "${req.agent.name}" (commands started from an agent, including its "!" shell prefix, count as the agent). Run it in a separate terminal.`,
    );
  }
  if (needTty && !req.caller.tty) throw forbidden("run this from an interactive terminal");
}

export function requireAgent(req: Req): AgentRow {
  if (!req.agent) {
    throw invalid("this command must run inside an agent session (or pass --as <agent-name>)");
  }
  return req.agent;
}

export const sender = (req: Req): Sender =>
  req.agent ? { kind: "agent", agent: req.agent } : { kind: "human" };
export const viewer = (req: Req): InboxTarget =>
  req.agent ? { agent: req.agent } : { human: true };
