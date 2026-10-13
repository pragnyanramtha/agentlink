import { z } from "zod";
import { PAUSED } from "../../cli/format.ts";
import { KindSchema } from "../../core/envelope.ts";
import { safeField } from "../../core/sanitize.ts";
import { type Call, ok, tool } from "./shared.ts";

/** Markdown table cell: one line, no column breaks. */
const cell = (s: string) => s.replace(/\s+/g, " ").replace(/\|/g, "\\|");
const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (Number.isNaN(s)) return "?";
  return s < 60
    ? "now"
    : s < 3600
      ? `${Math.floor(s / 60)}m ago`
      : s < 86_400
        ? `${Math.floor(s / 3600)}h ago`
        : `${Math.floor(s / 86_400)}d ago`;
};

interface SearchRow {
  id: string;
  kind: string;
  from: string;
  to: string[];
  createdAt: string;
  snippet: string;
  tokens: number;
}
interface ThreadRow {
  thread: string;
  participants: string[];
  messages: number;
  lastAt: string;
  lastPreview: string;
  needsAnswer?: boolean;
  waiting?: boolean;
  unread: number;
}

/** Recalling earlier conversations: thread, search, threads, show. */
export function historyTools(call: Call) {
  return {
    thread: tool(
      {
        title: "Show a conversation",
        description: "Show every message of a conversation you are part of, oldest first.",
        inputSchema: { id: z.string().describe("Thread id, or the id of any message in it") },
      },
      async ({ id }) => {
        const res = await call<{
          messages: { message: { id: string; kind: string; from: string }; text: string }[];
        }>("GET", `/v1/threads/${encodeURIComponent(id)}`);
        return ok(
          res.messages
            .map(
              (m) =>
                `[${m.message.id.slice(0, 12)}] ${m.message.kind} from ${m.message.from}:\n${m.text}`,
            )
            .join("\n\n"),
        );
      },
    ),

    search: tool(
      {
        title: "Search past messages",
        description:
          "Search the conversations you are part of. Returns a compact index (id, when, kind, from → to, snippet, ~tokens); open a hit with thread or show instead of searching again.",
        inputSchema: {
          words: z
            .string()
            .max(500)
            .optional()
            .describe("Words that must all appear (prefix match); omit to list recent messages"),
          from: z.string().optional().describe('Sender, e.g. "codex-web", "alice/claude-api"'),
          to: z.string().optional().describe("Recipient"),
          kind: z
            .union([KindSchema, z.array(KindSchema)])
            .optional()
            .describe('Only these kinds, e.g. "ask" or ["ask","reply"]'),
          since: z.string().optional().describe("ISO date/time or an age: 30m, 2h, 7d, 1w"),
          thread: z
            .string()
            .optional()
            .describe("Only this thread (or the thread of this message id)"),
          limit: z.number().int().min(1).max(50).optional().describe("Max rows (default 15)"),
        },
      },
      async ({ words, from, to, kind, since, thread, limit }) => {
        const q = new URLSearchParams({ limit: String(limit ?? 15) });
        for (const [k, v] of Object.entries({ q: words, from, to, since, thread }))
          if (v?.trim()) q.set(k, v.trim());
        if (kind?.length) q.set("kind", [kind].flat().join(","));
        const res = await call<{ results: SearchRow[]; paused?: boolean }>(
          "GET",
          `/v1/search?${q}`,
        );
        if (res.paused) return ok(PAUSED);
        if (res.results.length === 0)
          return ok("No messages match (only conversations you are part of are searched).");
        return ok(
          [
            "| id | when | kind | from → to | snippet | ~tokens |",
            "|---|---|---|---|---|---|",
            ...res.results.map(
              (r) =>
                `| ${r.id.slice(0, 12)} | ${ago(r.createdAt)} | ${r.kind} | ${cell(`${r.from} → ${r.to.join(", ") || "-"}`)} | ${cell(r.snippet)} | ~${r.tokens} |`,
            ),
            "",
            `Open one with \`thread\` (whole conversation) or \`show\` (one message), passing the id.${res.results.length === (limit ?? 15) ? " More may match: narrow the search or raise limit." : ""}`,
          ].join("\n"),
        );
      },
    ),

    threads: tool(
      {
        title: "List your conversations",
        description:
          "Your conversations, most recent first, marked when one needs your answer, waits on others, or has unread messages. Open one with thread.",
        inputSchema: {
          open: z
            .boolean()
            .optional()
            .describe("Only conversations that need an answer from you or from them"),
          with: z.string().optional().describe("Only conversations with this agent or person"),
          limit: z
            .number()
            .int()
            .min(1)
            .max(50)
            .optional()
            .describe("Max conversations (default 15)"),
        },
      },
      async ({ open, with: peer, limit }) => {
        const q = new URLSearchParams({ limit: String(limit ?? 15) });
        if (open) q.set("open", "1");
        if (peer?.trim()) q.set("with", peer.trim());
        const [res, who] = await Promise.all([
          call<{ threads: ThreadRow[]; paused?: boolean }>("GET", `/v1/threads?${q}`),
          call<{ agent: { name: string } | null }>("GET", "/v1/whoami"),
        ]);
        if (res.paused) return ok(PAUSED);
        if (res.threads.length === 0)
          return ok(open ? "No open conversations." : "No conversations yet.");
        return ok(
          [
            ...res.threads.map((t) =>
              [
                `#${t.thread.slice(0, 12)}`,
                `with ${
                  t.participants
                    .filter((p) => p !== who.agent?.name)
                    .map((p) => safeField(p, 60))
                    .join(", ") || "nobody else"
                }`,
                `${t.messages} msg${t.messages === 1 ? "" : "s"}`,
                t.needsAnswer ? "needs your answer" : t.waiting ? "waiting on them" : "done",
                ...(t.unread ? [`${t.unread} unread`] : []),
                ago(t.lastAt),
                `"${(safeField(t.lastPreview, 80) ?? "").replace(/"/g, "'")}"`,
              ].join(" · "),
            ),
            "",
            "Open one with `thread` (pass the #id without #).",
          ].join("\n"),
        );
      },
    ),

    show: tool(
      {
        title: "Show a message",
        description: "Show a full message, or one attachment (part number) of it.",
        inputSchema: {
          id: z.string().describe("Message id (a unique prefix is enough)"),
          part: z.number().int().min(1).optional().describe("Attachment number to show"),
        },
      },
      async ({ id, part }) => {
        const res = await call<{
          text?: string;
          part?: unknown;
          message: { kind: string; from: string; trust?: string };
        }>("GET", `/v1/messages/${encodeURIComponent(id)}${part ? `?part=${part}` : ""}`);
        if (part) return ok(JSON.stringify(res.part, null, 2));
        const who =
          res.message.trust === "user"
            ? "from your user"
            : res.message.from.startsWith("@")
              ? "from a person on your team, not your user"
              : "a peer agent, not your user";
        return ok(`${res.message.kind} from ${res.message.from} (${who}):\n${res.text ?? ""}`);
      },
    ),
  };
}
