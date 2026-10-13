import { LIMITS } from "../../../core/limits.ts";
import {
  type CliContext,
  type Command,
  optionalValue,
  out,
  parse,
  parseDuration,
  readText,
  splitRecipients,
  UsageError,
} from "../../args.ts";
import { ackWord, c, short, statusLine } from "../../format.ts";
import { withAck } from "./format.ts";
import type { DeliveryView, MessageView, SendResponse } from "./types.ts";

/** Prints the result of a send/ask; returns the exit code (1 when nobody could get it). */
function printSend(ctx: CliContext, res: SendResponse, waitMs: number): number {
  const bad = (state: string) => ["failed", "refused", "expired"].includes(state);
  const failedAll =
    (res.failed?.length ?? 0) > 0 ||
    (res.deliveries.length > 0 && res.deliveries.every((d) => bad(d.state)));
  out(ctx, res, () => (ctx.verbose ? verboseSend(res, waitMs) : compactSend(res)));
  // Exit codes: 0 sent/answered, 1 nobody could receive it, 3 no answer in time.
  return failedAll ? 1 : res.waited && res.timedOut ? 3 : 0;
}

/**
 * Just what matters: the answers for an ask, one line per recipient otherwise, and only
 * delivery states worth knowing about (offline, held, refused…). --verbose shows everything.
 */
export function compactSend(res: SendResponse): string {
  const bad = (state: string) => ["failed", "refused", "expired"].includes(state);
  const lines: string[] = [];
  const answers = res.replies ?? (res.reply ? [res.reply] : []);
  for (const r of answers) {
    const text = withAck(r.text, r.ack);
    lines.push(
      answers.length > 1 || text.includes("\n") ? `${c.bold(r.message.from)}: ${text}` : text,
    );
  }
  const answered = new Set(answers.map((r) => r.message.from));
  const sent: DeliveryView[] = [];
  const failed: string[] = [];
  for (const d of res.deliveries) {
    if (answered.has(d.to)) continue;
    if (bad(d.state)) failed.push(`${c.red("✗")} ${d.to}: ${sendNote(d)}`);
    else if (!res.waited) sent.push(d);
    else if (noteworthy(d)) lines.push(c.dim(`${d.to}: ${sendNote(d)}`));
  }
  if (sent.length) {
    // One line: who got it and the id to follow up with (status, thread); notes only if unusual.
    const solo = sent.length === 1 && noteworthy(sent[0] as DeliveryView) ? sent[0] : undefined;
    lines.push(
      `${c.green("✓")} sent to ${sent.map((d) => d.to).join(", ")} ${c.dim(`· ${short(res.message.id)}${solo ? ` · ${sendNote(solo)}` : ""}`)}`,
    );
    if (!solo)
      for (const d of sent.filter(noteworthy)) lines.push(c.dim(`  ${d.to}: ${sendNote(d)}`));
  }
  lines.push(...failed);
  if (res.groupHint)
    lines.push(c.dim("  (only to the sender; --all answers everyone in the group)"));
  if (!answers.length && res.waited) {
    const who = res.deliveries
      .filter((d) => !bad(d.state))
      .map((d) => d.to)
      .join(", ");
    if (res.paused) lines.push(c.yellow("agentlink is paused; nothing was delivered."));
    else if (res.offline && res.relayDown)
      lines.push(c.yellow("relay unreachable; queued, will send when it reconnects."));
    else if (res.offline)
      lines.push(c.yellow(`${who} offline; the answer will come to your inbox.`));
    else if (res.timedOut && who)
      lines.push(
        c.yellow(
          `no answer yet from ${who}; it will come to your inbox (agentlink status ${short(res.message.id)}).`,
        ),
      );
  } else if (answers.length && res.timedOut) {
    const silent = res.deliveries
      .filter((d) => !answered.has(d.to) && !bad(d.state))
      .map((d) => d.to);
    if (silent.length) lines.push(c.yellow(`no answer yet from ${silent.join(", ")}.`));
  }
  return lines.join("\n");
}

/** Deliveries a sender should hear about (anything but a normal hand-over). */
function noteworthy(d: { state: string; note?: string | null }): boolean {
  if (["held", "refused", "failed", "expired"].includes(d.state)) return true;
  return /offline|paused|muted|relay|held|queued here/i.test(d.note ?? "");
}

/** The sender-facing note of a delivery, in this machine's terms. */
function sendNote(d: { to: string; state: string; note?: string | null }): string {
  // The daemon words holds for teammates; a hold here waits for this machine's user.
  if (d.state === "held" && !/[/@]/.test(d.to))
    return "held until a person approves it on this machine (agentlink approvals)";
  return d.note && !/^(sent|queued|delivered|seen)$/.test(d.note) ? d.note : d.state;
}

function verboseSend(res: SendResponse, waitMs: number): string {
  const bad = (state: string) => ["failed", "refused", "expired"].includes(state);
  const lines = res.deliveries.map((d) =>
    bad(d.state)
      ? `${c.red("✗")} ${c.bold(d.to)}: ${d.state}${d.note ? ` (${d.note})` : ""}`
      : `${c.cyan("→")} ${c.bold(d.to)}: ${d.note ?? d.state}`,
  );
  lines.push(
    c.dim(`  message ${res.message.id} (${res.message.kind}, thread ${res.message.thread})`),
  );
  const answers = res.replies ?? (res.reply ? [res.reply] : []);
  for (const r of answers) {
    lines.push(
      "",
      `${c.green("←")} ${r.message.kind} from ${c.bold(r.message.from)} ${c.dim(`(${r.message.id})`)}:`,
    );
    lines.push(withAck(r.text, r.ack));
  }
  if (!answers.length && res.waited && res.timedOut)
    lines.push(c.yellow(`no answer within ${Math.round(waitMs / 1000)}s`));
  return lines.join("\n");
}

async function sendCommon(
  ctx: CliContext,
  opts: {
    to?: string[];
    kind: string;
    text: string;
    replyTo?: string;
    thread?: string;
    waitMs: number;
    ttl?: string;
    force?: boolean;
    replyAll?: boolean;
  },
): Promise<number> {
  if (!opts.text.trim()) throw new UsageError("message text is empty");
  const offered = ["info", "ask", "request", "handoff", "review_request", "reply", "ack"];
  if (!offered.includes(opts.kind)) {
    throw new UsageError(
      `unknown --kind "${opts.kind}" (use: info, request, handoff, review_request, or ask)`,
    );
  }
  const ttlMs = opts.ttl ? parseDuration(opts.ttl, 0, "m") : 0;
  await ctx.client.ensureDaemon();
  // A wait can take minutes: on a terminal, say so (stderr, cleared when done).
  const who = opts.to?.join(", ") ?? "an answer";
  const stop =
    opts.waitMs > 0 && !ctx.json
      ? statusLine(
          (s) => `waiting for ${who}… ${s}s (Ctrl-C to stop; the answer still reaches your inbox)`,
        )
      : () => {};
  let res: SendResponse;
  try {
    res = await ctx.client.request<SendResponse>(
      "POST",
      "/v1/messages",
      {
        ...(opts.to ? { to: opts.to } : {}),
        kind: opts.kind,
        text: opts.text,
        ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
        ...(opts.thread ? { thread: opts.thread } : {}),
        ...(opts.waitMs > 0 ? { waitMs: opts.waitMs } : {}),
        ...(ttlMs ? { ttlMs } : {}),
        ...(opts.force ? { force: true } : {}),
        ...(opts.replyAll ? { replyAll: true } : {}),
      },
      { timeoutMs: opts.waitMs > 0 ? opts.waitMs + 10_000 : 15_000 },
    );
  } finally {
    stop();
  }
  return printSend(ctx, res, opts.waitMs);
}

export const send: Command = async (ctx) => {
  const { values, positionals } = parse(optionalValue(ctx.argv, "wait", "w"), {
    kind: { type: "string", short: "k", default: "info" },
    thread: { type: "string", short: "t" },
    wait: { type: "string", short: "w" },
    stdin: { type: "boolean" },
    ttl: { type: "string" },
    force: { type: "boolean" },
    timeout: { type: "string" },
  });
  const [to, ...rest] = positionals;
  if (!to)
    throw new UsageError(
      'usage: agentlink send <agent>[,<agent>…] "<message>" [--kind ask|request|handoff|review_request]',
    );
  const kind = String(values.kind);
  // --wait [d] and --timeout <d> both wait for an answer (same as ask).
  const waitMs =
    values.timeout !== undefined
      ? parseDuration(values.timeout, LIMITS.cliAskDefaultWaitMs)
      : values.wait !== undefined
        ? parseDuration(values.wait, LIMITS.cliAskDefaultWaitMs)
        : 0;
  return sendCommon(ctx, {
    to: splitRecipients(to),
    kind,
    text: await readText(rest, Boolean(values.stdin)),
    ...(values.thread ? { thread: values.thread } : {}),
    waitMs,
    ...(values.ttl ? { ttl: values.ttl } : {}),
    ...(values.force ? { force: true } : {}),
  });
};

export const ask: Command = async (ctx) => {
  const { values, positionals } = parse(optionalValue(ctx.argv, "wait", "w"), {
    timeout: { type: "string" },
    wait: { type: "string", short: "w" },
    "no-wait": { type: "boolean" },
    thread: { type: "string", short: "t" },
    stdin: { type: "boolean" },
    force: { type: "boolean" },
  });
  const [to, ...rest] = positionals;
  if (!to)
    throw new UsageError('usage: agentlink ask <agent> "<question>" [--timeout 110s] [--no-wait]');
  return sendCommon(ctx, {
    to: splitRecipients(to),
    kind: "ask",
    text: await readText(rest, Boolean(values.stdin)),
    ...(values.thread ? { thread: values.thread } : {}),
    waitMs: values["no-wait"]
      ? 0
      : parseDuration(values.timeout ?? values.wait, LIMITS.cliAskDefaultWaitMs),
    ...(values.force ? { force: true } : {}),
  });
};

export const reply: Command = async (ctx) => {
  const { values, positionals } = parse(optionalValue(ctx.argv, "wait", "w"), {
    wait: { type: "string", short: "w" },
    stdin: { type: "boolean" },
    kind: { type: "string", short: "k", default: "reply" },
    all: { type: "boolean", short: "a" },
  });
  const [id, ...rest] = positionals;
  if (!id) throw new UsageError('usage: agentlink reply <message-id> "<answer>" [--all]');
  return sendCommon(ctx, {
    kind: String(values.kind),
    replyTo: id,
    text: await readText(rest, Boolean(values.stdin)),
    waitMs: values.wait !== undefined ? parseDuration(values.wait, LIMITS.cliAskDefaultWaitMs) : 0,
    ...(values.all ? { replyAll: true } : {}),
  });
};

export const ack: Command = async (ctx) => {
  const { values, positionals } = parse(ctx.argv, {
    accept: { type: "boolean" },
    decline: { type: "boolean" },
  });
  const [id, ...rest] = positionals;
  if (!id) throw new UsageError('usage: agentlink ack <message-id> [--accept|--decline] ["note"]');
  if (values.accept && values.decline)
    throw new UsageError("choose --accept or --decline, not both");
  const ackValue = values.accept ? "accept" : values.decline ? "decline" : "processed";
  await ctx.client.ensureDaemon();
  const res = await ctx.client.request<{ message: MessageView; deliveries: DeliveryView[] }>(
    "POST",
    `/v1/messages/${encodeURIComponent(id)}/ack`,
    { ack: ackValue, ...(rest.length ? { note: rest.join(" ") } : {}) },
  );
  out(
    ctx,
    res,
    () =>
      `${c.green("✓")} ${ackWord(ackValue)} · sent to ${res.deliveries.map((d) => d.to).join(", ")}`,
  );
  return 0;
};
