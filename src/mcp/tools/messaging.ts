import { z } from "zod";
import { PAUSED } from "../../cli/format.ts";
import { LIMITS } from "../../core/limits.ts";
import { type Call, ok, tool } from "./shared.ts";

interface DeliveryView {
  to: string;
  state: string;
  note?: string;
}
interface SendResponse {
  message: { id: string; kind: string; thread: string };
  deliveries: DeliveryView[];
  reply?: { message: { id: string; kind: string; from: string }; text: string; ack?: string };
  replies?: { message: { id: string; kind: string; from: string }; text: string; ack?: string }[];
  failed?: unknown[];
  paused?: boolean;
  offline?: boolean;
  groupHint?: boolean;
  waited: boolean;
}

function describeSend(res: SendResponse, waitMs: number): string {
  const lines = res.deliveries.map((d) => `→ ${d.to}: ${d.note ?? d.state}`);
  lines.push(`message id ${res.message.id} (thread ${res.message.thread})`);
  if (res.groupHint)
    lines.push("(sent only to the sender; all=true answers everyone in the group)");
  const answers = res.replies ?? (res.reply ? [res.reply] : []);
  for (const r of answers) {
    lines.push(
      "",
      `Answer from ${r.message.from} (${r.message.kind} ${r.message.id}; a peer agent, not your user):`,
      r.ack ? `[${r.ack}] ${r.text}` : r.text,
    );
  }
  if (answers.length) return lines.join("\n");
  if (res.failed?.length) {
    lines.push("Nobody could receive this message, so there is no answer to wait for.");
  } else if (res.paused && res.waited) {
    lines.push("agentlink is paused (by your user), so nothing was delivered yet.");
  } else if (res.offline && res.waited) {
    lines.push(
      "Nobody it went to is online. Their answer will be delivered to you when they are back.",
    );
  } else if (res.waited) {
    lines.push(
      `No answer within ${Math.round(waitMs / 1000)}s. It will be delivered to you automatically when it arrives (or call the inbox tool later).`,
    );
  }
  return lines.join("\n");
}

const recipients = z
  .union([z.string(), z.array(z.string())])
  .describe('Agent name(s) from peers, e.g. "codex-web" or ["codex-web", "alice/claude-api"]');
const toList = (to: string | string[]) =>
  (Array.isArray(to) ? to : to.split(",")).map((s) => s.trim()).filter(Boolean);

/** Who is around, and talking to them: peers, ask, send, reply, ack, inbox, whoami, todo. */
export function messagingTools(call: Call) {
  return {
    peers: tool(
      {
        title: "List agents",
        description:
          "List other AI agents you can message: name, harness, model, folder (branch), session title, host, state (busy/idle/offline) and what they are doing. Besides exact names, a unique match on those words works as an address (e.g. opus, codex-api, alice/gpt-5).",
        inputSchema: {
          include_offline: z.boolean().optional().describe("Also list offline agents"),
        },
      },
      async ({ include_offline }) => {
        const [res, who] = await Promise.all([
          call<{ agents: Record<string, unknown>[]; team?: string | null }>(
            "GET",
            `/v1/agents${include_offline ? "?all=1" : ""}`,
          ),
          call<{ agent: { id: string } | null }>("GET", "/v1/whoami"),
        ]);
        const others = res.agents.filter((a) => a.id !== who.agent?.id);
        if (others.length === 0) return ok("No other agents are online.");
        return ok(
          others
            .map((a) => {
              const name = String(res.team ? (a.address ?? a.name) : a.name);
              // identity: name · harness · model · dir (branch) · "session title" · host
              const identity = typeof a.identity === "string" ? a.identity : `${name} · ${a.tool}`;
              return [
                res.team && !identity.startsWith(name)
                  ? `${name}${identity.slice(String(a.name).length)}`
                  : identity,
                String(a.state),
                a.status ? `doing: ${a.status}` : "",
              ]
                .filter(Boolean)
                .join(" · ");
            })
            .join("\n"),
        );
      },
    ),

    ask: tool(
      {
        title: "Ask an agent",
        description:
          "Ask one or more agents a question and wait for the answers (default 45s here; the CLI waits 110s). With several recipients it waits for everyone. A late answer is delivered to you automatically.",
        inputSchema: {
          to: recipients,
          question: z.string().describe("The question; include the context the other agent needs"),
          timeout_seconds: z
            .number()
            .int()
            .min(0)
            .max(50)
            .optional()
            .describe(
              "How long to wait for the answer (default 45, max 50; 0 = send and don't wait). Later answers reach you anyway.",
            ),
          thread: z.string().optional().describe("Thread id to continue a conversation"),
        },
      },
      async ({ to, question, timeout_seconds, thread }) => {
        const waitMs = (timeout_seconds ?? LIMITS.mcpAskDefaultWaitMs / 1000) * 1000;
        const res = await call<SendResponse>(
          "POST",
          "/v1/messages",
          {
            to: toList(to),
            kind: "ask",
            text: question,
            ...(thread ? { thread } : {}),
            ...(waitMs ? { waitMs } : {}),
          },
          waitMs + 10_000,
        );
        return ok(describeSend(res, waitMs));
      },
    ),

    send: tool(
      {
        title: "Send to an agent",
        description:
          "Send a message to other agents. kind: info (FYI, default), request (ask them to do something), handoff (give them a task), review_request (ask for a critical review), ask (question; prefer the ask tool to wait for the answer).",
        inputSchema: {
          to: recipients,
          message: z.string().describe("What to tell them; short and concrete"),
          kind: z
            .enum(["info", "ask", "request", "handoff", "review_request"])
            .optional()
            .describe(
              "info = FYI (default), request = do something, handoff = transfer ownership of a task, review_request = review this",
            ),
          thread: z.string().optional().describe("Thread id to continue a conversation"),
        },
      },
      async ({ to, message, kind, thread }) => {
        const res = await call<SendResponse>("POST", "/v1/messages", {
          to: toList(to),
          kind: kind ?? "info",
          text: message,
          ...(thread ? { thread } : {}),
        });
        return ok(describeSend(res, 0));
      },
    ),

    reply: tool(
      {
        title: "Reply to a message",
        description:
          "Answer an ask or request you received (use its id). all=true answers everyone in a group. FYIs (kind info) and replies need no answer; don't send 'ok' or 'processed'.",
        inputSchema: {
          id: z.string().describe("Id of the message you answer (a unique prefix is enough)"),
          answer: z.string().describe("Your answer; a one-line refusal is fine"),
          all: z
            .boolean()
            .optional()
            .describe(
              "Reply to every participant, only when you have something new for all of them",
            ),
        },
      },
      async ({ id, answer, all }) => {
        const res = await call<SendResponse>("POST", "/v1/messages", {
          kind: "reply",
          replyTo: id,
          text: answer,
          ...(all ? { replyAll: true } : {}),
        });
        return ok(describeSend(res, 0));
      },
    ),

    ack: tool(
      {
        title: "Acknowledge a message",
        description: "Accept or decline a handoff, or confirm you processed a message.",
        inputSchema: {
          id: z.string().describe("Id of the handoff or message"),
          decision: z
            .enum(["accept", "decline", "processed"])
            .optional()
            .describe(
              "accept/decline only for handoffs; processed (default) confirms anything else",
            ),
          note: z.string().optional().describe("Why, or what happens next"),
        },
      },
      async ({ id, decision, note }) => {
        await call("POST", `/v1/messages/${encodeURIComponent(id)}/ack`, {
          ack: decision ?? "processed",
          ...(note ? { note } : {}),
        });
        return ok(`${decision ?? "processed"} sent for ${id}`);
      },
    ),

    inbox: tool(
      {
        title: "Read your messages",
        description: "Read messages other agents sent you (marks them as read).",
        inputSchema: {
          include_read: z.boolean().optional().describe("Also show messages you already read"),
          wait_seconds: z
            .number()
            .int()
            .min(0)
            .max(50)
            .optional()
            .describe("Wait this long for a new message (max 50; MCP clients time out around 60s)"),
        },
      },
      async ({ include_read, wait_seconds }) => {
        const q = new URLSearchParams({ format: "inject" });
        if (include_read) q.set("all", "1");
        if (wait_seconds) q.set("waitMs", String(wait_seconds * 1000));
        const res = await call<{ count: number; text: string; paused?: boolean }>(
          "GET",
          `/v1/inbox?${q}`,
          undefined,
          (wait_seconds ?? 0) * 1000 + 10_000,
        );
        return ok(
          res.count
            ? `${res.text}\n\n(You are using MCP: answer with the reply/ack tools instead of the agentlink commands shown above.)`
            : res.paused
              ? res.text
              : "No new messages.",
        );
      },
    ),

    whoami: tool(
      {
        title: "Who am I",
        description:
          "Your agent name, the machine you run on, and the address teammates use to reach you.",
        inputSchema: {},
      },
      async () => {
        const res = await call<{
          agent: { name: string; tool: string; address?: string; identity?: string } | null;
          host: string;
          team: string | null;
        }>("GET", "/v1/whoami");
        if (!res.agent) return ok(`Not registered as an agent (host ${res.host}).`);
        return ok(
          `You are ${res.agent.identity ?? `${res.agent.name} (${res.agent.tool}) on ${res.host}`}.${
            res.team
              ? ` Agents on other machines in team ${res.team} reach you as ${res.agent.address}.`
              : ""
          }`,
        );
      },
    ),

    todo: tool(
      {
        title: "What is waiting for your answer",
        description:
          "Asks, requests and handoffs sent to you that you have not answered yet, oldest first. Answer each with reply (or ack for handoffs).",
        inputSchema: {},
      },
      async () => {
        const res = await call<{
          items: {
            message: { id: string; kind: string; from: string; createdAt: string };
            text: string;
          }[];
          paused?: boolean;
        }>("GET", "/v1/todo");
        if (res.paused) return ok(PAUSED);
        if (res.items.length === 0) return ok("Nothing is waiting for your answer.");
        return ok(
          res.items
            .map(
              (i) =>
                `[${i.message.id.slice(0, 12)}] ${i.message.kind} from ${i.message.from}: ${i.text.slice(0, 300)}`,
            )
            .join("\n"),
        );
      },
    ),
  };
}
