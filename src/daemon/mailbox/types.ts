import type { AckValue, Addr, Envelope, Kind, Part } from "../../core/envelope.ts";
import type { RemoteAgent } from "../relay-client.ts";
import type { AgentRow, DeliveryRow, InboxItem, MessageRow } from "../types.ts";

export interface SendInput {
  to?: string[];
  kind: Kind;
  text?: string;
  parts?: Part[];
  replyTo?: string;
  thread?: string;
  taskId?: string;
  wait?: boolean;
  ttlMs?: number;
  hops?: number;
  ack?: AckValue;
  /** Send to teammates even though the text looks like it contains a secret. */
  force?: boolean;
  /** Answer everyone in the original message's conversation (group chat). */
  replyAll?: boolean;
}

export interface Recipient {
  addr: Addr;
  toAddr: string;
  agent?: AgentRow;
  human?: boolean;
  /** Team member handle for recipients on other machines. */
  remote?: string;
}

export interface SendResult {
  message: Record<string, unknown>;
  deliveries: Record<string, unknown>[];
  queued: InboxItem[];
}

export type InboxTarget = { agent: AgentRow } | { human: true };

/** History filters (search, log). Addresses as people type them: "alpha", "me/alpha", "@bob". */
export interface MessageFilter {
  from?: string;
  to?: string;
  kinds?: Kind[];
  since?: string;
  until?: string;
  thread?: string;
  repo?: string;
  /** Only what the viewer sent. */
  mine?: boolean;
}

export interface SearchRow {
  id: string;
  thread: string;
  kind: Kind;
  from: string;
  to: string[];
  createdAt: string;
  snippet: string;
  tokens: number;
}

export interface ThreadSummary {
  thread: string;
  subject: string;
  participants: string[];
  messages: number;
  lastAt: string;
  lastFrom: string;
  lastPreview: string;
  open: boolean;
  /** An ask/request/handoff in it waits for the viewer's answer. */
  needsAnswer: boolean;
  /** The viewer waits for someone else's answer. */
  waiting: boolean;
  unread: number;
}

/** Where a conversation stands, the same for every viewer who sees the same messages. */
export interface ThreadStatus {
  /** held (mail waits for a person's approval) > waiting_on_you > awaiting > answered. */
  state: "held" | "waiting_on_you" | "awaiting" | "answered";
  /** Who still owes an answer to an ask/request/handoff/review (not replied, acked or refused). */
  awaiting: string[];
  /** Held deliveries. */
  held: number;
}

export type WaitOutcome =
  | { kind: "reply"; message: MessageRow }
  | { kind: "failed"; deliveries: DeliveryRow[] }
  | { kind: "timeout" };

/** How the mailbox reaches teammates (implemented by the relay client). */
export interface RemoteRouter {
  teamName: string;
  /** This device's handle in the team (how teammates address this machine). */
  selfHandle: string;
  /** Whether any device of a teammate is connected to the relay. */
  online(handle: string): boolean;
  /** Whether that teammate's agent session is running (its device is connected and says so). */
  agentOnline(handle: string, agent: string): boolean;
  /** Current name of a teammate's agent that used to be called `agent`. */
  aliasesOf(handle: string, agent: string): string | undefined;
  /** What a teammate's agent says it is (tool, host, model, title, project), from presence. */
  infoOf(handle: string, agent: string): RemoteInfo | undefined;
  /** All of a teammate's agents from presence (for facet and tag addresses). */
  agentInfos(handle: string): RemoteInfo[];
  connected(): boolean;
  handles(): string[];
  agentsOf(handle: string): string[];
  deliver(handle: string, envelope: Envelope): number;
  receipt(
    handle: string,
    receipt: { messageId: string; to: string; state: string; note?: string },
  ): void;
}

export type RemoteInfo = Pick<
  RemoteAgent,
  "name" | "tool" | "state" | "host" | "model" | "title" | "project" | "branch" | "sid" | "aliases"
>;
