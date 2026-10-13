import { type Command, optionalValue, out, parse, parseDuration, UsageError } from "../../args.ts";
import { ago, c, deliveryColor, PAUSED, reLine, stateLabel } from "../../format.ts";
import { printItems, threadText } from "./format.ts";
import type { DeliveryView, InboxItemView, MessageView, ThreadView } from "./types.ts";

export const inbox: Command = async (ctx) => {
  const { values } = parse(optionalValue(ctx.argv, "wait", "w"), {
    all: { type: "boolean", short: "a" },
    peek: { type: "boolean" },
    wait: { type: "string", short: "w" },
    limit: { type: "string", short: "n" },
    format: { type: "string" },
  });
  const format = values.format ?? (process.stdout.isTTY || ctx.json ? "text" : "inject");
  if (!["text", "inject"].includes(format)) throw new UsageError("--format must be text or inject");
  await ctx.client.ensureDaemon();
  const q = new URLSearchParams();
  if (values.all) q.set("all", "1");
  if (values.peek) q.set("peek", "1");
  if (values.limit) q.set("limit", values.limit);
  const waitMs = values.wait !== undefined ? parseDuration(values.wait, 60_000) : 0;
  if (waitMs) q.set("waitMs", String(waitMs));
  if (format === "inject" && !ctx.json) {
    q.set("format", "inject");
    const res = await ctx.client.request<{ count: number; text: string }>(
      "GET",
      `/v1/inbox?${q}`,
      undefined,
      {
        timeoutMs: waitMs + 10_000,
      },
    );
    process.stdout.write(
      `${res.count || (res as { paused?: boolean }).paused ? res.text : "No new agentlink messages."}\n`,
    );
    return 0;
  }
  const res = await ctx.client.request<{ items: InboxItemView[]; paused?: boolean }>(
    "GET",
    `/v1/inbox?${q}`,
    undefined,
    { timeoutMs: waitMs + 10_000 },
  );
  out(ctx, res, () => (res.paused ? c.yellow(PAUSED) : printItems(res.items, Boolean(values.all))));
  return 0;
};

export const show: Command = async (ctx) => {
  const { values, positionals } = parse(ctx.argv, {
    part: { type: "string", short: "p" },
    raw: { type: "boolean" },
  });
  const [id] = positionals;
  if (!id) throw new UsageError("usage: agentlink show <message-id> [--part N] [--raw]");
  await ctx.client.ensureDaemon();
  const q = new URLSearchParams();
  if (values.part) q.set("part", values.part);
  if (values.raw) q.set("raw", "1");
  const res = await ctx.client.request<{
    message: MessageView;
    text?: string;
    part?: {
      kind: string;
      text?: string;
      data?: unknown;
      file?: { name?: string; bytes?: string };
    };
    attachments?: string[];
    deliveries?: DeliveryView[];
  }>("GET", `/v1/messages/${encodeURIComponent(id)}?${q}`);
  out(ctx, res, () => {
    if (res.part) {
      const p = res.part;
      if (p.kind === "text") return p.text ?? "";
      if (p.kind === "data") return JSON.stringify(p.data, null, 2);
      return p.file?.bytes
        ? Buffer.from(p.file.bytes, "base64").toString("utf8")
        : JSON.stringify(p.file);
    }
    if (values.raw && (res as { envelope?: unknown }).envelope) {
      return JSON.stringify((res as { envelope?: unknown }).envelope, null, 2);
    }
    const m = res.message;
    const lines = [
      `${c.bold(m.kind)} from ${c.cyan(m.from)} ${c.dim(`· ${ago(m.createdAt)} · ${m.id} · thread ${m.thread}`)}`,
      m.re
        ? c.dim(`  ${reLine(m.re)} · ${m.re.id}`)
        : m.replyTo
          ? c.dim(`  in reply to ${m.replyTo}`)
          : "",
      "",
      res.text ?? "",
      ...(res.attachments ?? []).map((a) => c.dim(`[${a}]`)),
      "",
      ...(res.deliveries ?? []).map(
        (d) =>
          `${c.dim("to")} ${d.to}: ${deliveryColor(stateLabel(d))}${d.method ? c.dim(` via ${d.method}`) : ""}`,
      ),
    ];
    return lines.filter((l, i) => l !== "" || i > 1).join("\n");
  });
  return 0;
};

export const thread: Command = async (ctx) => {
  const { values, positionals } = parse(ctx.argv, { allow: { type: "string" } });
  const [id] = positionals;
  if (!id) throw new UsageError("usage: agentlink thread <thread-or-message-id> [--allow N]");
  await ctx.client.ensureDaemon();
  if (values.allow) {
    await ctx.client.request("POST", `/v1/threads/${encodeURIComponent(id)}/allow`, {
      extra: Number(values.allow),
    });
    process.stdout.write(
      `${c.green("✓")} thread ${id} may continue for ${values.allow} more messages\n`,
    );
    return 0;
  }
  const res = await ctx.client.request<ThreadView>("GET", `/v1/threads/${encodeURIComponent(id)}`);
  out(ctx, res, () => threadText(res));
  return 0;
};

export const todo: Command = async (ctx) => {
  parse(ctx.argv, {});
  await ctx.client.ensureDaemon();
  const res = await ctx.client.request<{ items: InboxItemView[]; paused?: boolean }>(
    "GET",
    "/v1/todo",
  );
  out(ctx, res, () =>
    res.paused
      ? c.yellow(PAUSED)
      : res.items.length === 0
        ? c.dim("Nothing waiting for an answer from you.")
        : [
            c.bold(`${res.items.length} waiting for your answer:`),
            ...res.items.map(
              (i) =>
                `  ${c.dim(i.message.id.slice(0, 12))} ${c.bold(i.message.kind.padEnd(8))} from ${c.cyan(i.message.from)} ${c.dim(ago(i.message.createdAt))}  "${i.text.replace(/\s+/g, " ").slice(0, 80)}"`,
            ),
            c.dim(
              '  answer: agentlink reply <id> "…"   ·   handoffs: agentlink ack <id> --accept|--decline',
            ),
          ].join("\n"),
  );
  return 0;
};
