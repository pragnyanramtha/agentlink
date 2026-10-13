import { type Command, FILTER_OPTIONS, filterQuery, out, parse, UsageError } from "../../args.ts";
import { ago, c, deliveryColor, PAUSED, short, stateLabel } from "../../format.ts";
import { extraNote, logText, receipts, watchLine } from "./format.ts";
import type { DeliveryView, MessageView } from "./types.ts";

export const status: Command = async (ctx) => {
  const { positionals } = parse(ctx.argv, {});
  await ctx.client.ensureDaemon();
  const [id] = positionals;
  if (id) {
    const res = await ctx.client.request<{ message: MessageView; deliveries: DeliveryView[] }>(
      "GET",
      `/v1/messages/${encodeURIComponent(id)}?peek=1`,
    );
    out(ctx, res, () =>
      [
        `${c.bold(res.message.kind)} ${short(res.message.id)} ${c.dim(`from ${res.message.from} · ${ago(res.message.createdAt)}`)}`,
        ...res.deliveries.map((d) => {
          const note = extraNote(d);
          const times = receipts(d, res.message.createdAt);
          return `  ${d.to}: ${deliveryColor(stateLabel(d))}${d.method ? c.dim(` via ${d.method}`) : ""}${note ? c.dim(` · ${note}`) : ""}${times ? c.dim(` · ${times}`) : ""}`;
        }),
      ].join("\n"),
    );
    return 0;
  }
  const who = await ctx.client.request<{ agent: { name: string } | null; handle: string }>(
    "GET",
    "/v1/whoami",
  );
  const me = who.agent?.name ?? `@${who.handle}`;
  const log = await ctx.client.request<{
    messages: { message: MessageView; deliveries: DeliveryView[] }[];
    paused?: boolean;
  }>("GET", "/v1/log?limit=10&mine=1");
  const mine = log.messages;
  out(ctx, { me, messages: mine, ...(log.paused ? { paused: true } : {}) }, () =>
    log.paused
      ? c.yellow(PAUSED)
      : mine.length === 0
        ? c.dim(`No messages sent by ${me} yet.`)
        : mine
            .map(
              ({ message: m, deliveries }) =>
                `${c.bold(m.kind)} ${c.dim(short(m.id))} "${m.preview}"\n${deliveries
                  .map(
                    (d) =>
                      `  → ${d.to}: ${deliveryColor(stateLabel(d))}${d.method ? c.dim(` via ${d.method}`) : ""}`,
                  )
                  .join("\n")}`,
            )
            .join("\n"),
  );
  return 0;
};

export const log: Command = async (ctx) => {
  const { values } = parse(ctx.argv, {
    limit: { type: "string", short: "n", default: "30" },
    ...FILTER_OPTIONS,
  });
  if (!/^\d+$/.test(String(values.limit))) throw new UsageError("-n must be a number");
  const q = await filterQuery(values);
  const filtered = q.size > 0;
  q.set("limit", String(values.limit));
  await ctx.client.ensureDaemon();
  const res = await ctx.client.request<{
    messages: { message: MessageView; deliveries: DeliveryView[] }[];
    paused?: boolean;
  }>("GET", `/v1/log?${q}`);
  out(ctx, res, () =>
    res.paused
      ? c.yellow(PAUSED)
      : filtered && !res.messages.length
        ? c.dim("No messages match those filters.")
        : logText(res.messages),
  );
  return 0;
};

export const watch: Command = async (ctx) => {
  parse(ctx.argv, {});
  await ctx.client.ensureDaemon();
  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  if (!ctx.json) process.stdout.write(c.dim("watching agentlink events (Ctrl-C to stop)…\n"));
  const kinds = new Map<string, string>();
  let last = "";
  let repeats = 1;
  await ctx.client.events((event) => {
    if (ctx.json) {
      process.stdout.write(`${JSON.stringify(event)}\n`);
      return;
    }
    const line = watchLine(event, kinds);
    if (!line) return;
    if (event.type === "delivery" && line.key === last) {
      // The same update again: count it on the previous line (a terminal) or skip it.
      repeats++;
      if (process.stdout.isTTY)
        process.stdout.write(`\u001b[1A\r\u001b[K${line.text}${c.dim(` ×${repeats}`)}\n`);
      return;
    }
    last = event.type === "delivery" ? line.key : "";
    repeats = 1;
    process.stdout.write(`${line.text}\n`);
  }, controller.signal);
  return 0;
};
