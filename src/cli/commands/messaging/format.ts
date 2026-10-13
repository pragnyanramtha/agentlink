import {
  ackWord,
  ago,
  c,
  clock,
  deliveryColor,
  indent,
  reLine,
  short,
  span,
  stateColor,
  stateLabel,
  table,
  when,
} from "../../format.ts";
import type { DeliveryView, InboxItemView, MessageView, ThreadView } from "./types.ts";

/** "[accepted] on it"; just "[accepted]" when there is no note. */
export function withAck(text: string, ack: string | undefined): string {
  if (!ack) return text;
  return text === ack || ackWord(text) === ackWord(ack)
    ? `[${ackWord(ack)}]`
    : `[${ackWord(ack)}] ${text}`;
}

export function printItems(items: InboxItemView[], all = false): string {
  if (items.length === 0) return c.dim(all ? "No messages." : "No new messages.");
  return items
    .map((i) => {
      const m = i.message;
      const id = short(m.id);
      const head = `${c.bold(m.kind)} from ${c.cyan(m.from)} ${c.dim(`· ${ago(m.createdAt)} · ${id}`)}`;
      const re = m.re ? c.dim(`  ${reLine(m.re)}`) : "";
      const body = indent(withAck(i.text, i.ack));
      const atts = i.attachments.map((a) => c.dim(`  [${a}]`));
      const hint = ["ask", "request", "review_request"].includes(m.kind)
        ? c.dim(`  reply: agentlink reply ${id} "<answer>"`)
        : m.kind === "handoff"
          ? c.dim(`  accept: agentlink ack ${id} --accept   decline: agentlink ack ${id} --decline`)
          : "";
      return [head, re, body, ...atts, hint].filter(Boolean).join("\n");
    })
    .join("\n\n");
}

/** The value of an ack in a thread: given by newer daemons, else read off the handoff's receipt. */
function ackValueOf(entry: ThreadView["messages"][number], all: ThreadView["messages"]) {
  const { message: m, text, ack } = entry;
  if (m.kind !== "ack") return undefined;
  if (ack) return ackWord(ack);
  for (const x of all) {
    for (const d of x.deliveries) {
      if (d.replyId !== m.id && !(x.message.id === m.replyTo && d.to === m.from)) continue;
      // The receipt keeps "accepted: …" even after a later reply changes its state.
      const word = /^(accepted|declined)\b/.exec(d.note ?? "")?.[1];
      if (word) return word;
    }
  }
  if (["accept", "decline", "processed"].includes(text)) return ackWord(text);
  const target = all.find((x) => x.message.id === m.replyTo);
  return target && target.message.kind !== "handoff" ? "processed" : undefined;
}

export function threadText(res: ThreadView): string {
  return [
    c.dim(`thread ${short(res.thread)} · ${res.messages.length} message(s)`),
    ...res.messages.map((entry) => {
      const { message: m, text, deliveries } = entry;
      const to = deliveries.map((d) => `${d.to} (${deliveryColor(stateLabel(d))})`).join(", ");
      const re = m.re ? `\n${c.dim(`  ${reLine(m.re)}`)}` : "";
      const body = withAck(text, ackValueOf(entry, res.messages));
      return `\n${c.bold(m.kind)} ${c.cyan(m.from)} → ${to} ${c.dim(`· ${ago(m.createdAt)} · ${short(m.id)}`)}${re}\n${indent(body)}`;
    }),
  ].join("\n");
}

/** When each receipt came: "delivered immediately, seen 12s after delivery, replied 2m later". */
export function receipts(d: DeliveryView, createdAt: string): string {
  const steps = (
    [
      ["delivered", d.deliveredAt],
      ["seen", d.seenAt],
      [stateLabel({ state: "acked", note: d.note }), d.ackedAt],
      ["replied", d.repliedAt],
    ] as [string, string | null | undefined][]
  )
    .filter((s): s is [string, string] => Boolean(s[1]))
    .sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]));
  let prev: [string, string] = ["sending", createdAt];
  return steps
    .map(([what, at], i) => {
      const ms = Date.parse(at) - Date.parse(prev[1]);
      const after =
        i === 0 ? "after sending" : prev[0] === "delivered" ? "after delivery" : "later";
      prev = [what, at];
      return `${what} ${ms < 1000 ? (i === 0 ? "immediately" : "right away") : `${span(ms)} ${after}`}`;
    })
    .join(", ");
}

/** A delivery note worth showing next to its state (not the state again). */
export function extraNote(d: DeliveryView): string {
  const note =
    stateLabel(d) === d.state
      ? (d.note ?? "")
      : (d.note ?? "").replace(/^(accepted|declined)(: )?/, "");
  return note && note !== d.state ? note : "";
}

export function logText(
  messages: { message: MessageView; deliveries: DeliveryView[] }[],
  now = Date.now(),
): string {
  if (messages.length === 0) return c.dim("No messages yet.");
  return table(
    messages.map(({ message: m, deliveries }) => [
      c.dim(when(m.createdAt, now)),
      c.dim(short(m.id)),
      c.bold(m.kind),
      c.cyan(m.from),
      deliveries.length
        ? deliveries.map((d) => `${d.to} ${deliveryColor(stateLabel(d))}`).join(", ")
        : c.dim("(no recipient here)"),
      c.dim(`"${m.preview}"${m.re ? ` · ${reLine(m.re)}` : ""}`),
    ]),
    ["WHEN", "ID", "KIND", "FROM", "TO", "MESSAGE"],
  );
}

/**
 * One line of `agentlink watch`; `key` is the line without its time, so identical
 * delivery updates can be collapsed. `kinds` remembers message kinds by id.
 */
export function watchLine(
  event: Record<string, unknown>,
  kinds: Map<string, string>,
  now = new Date(),
): { text: string; key: string } | undefined {
  let key: string | undefined;
  if (event.type === "agent") {
    const a = event.agent as Record<string, string>;
    key = `${c.blue("agent  ")} ${c.bold(a.name ?? "?")} ${stateColor(a.state ?? "")}${a.status ? c.dim(` · ${a.status}`) : ""}`;
  } else if (event.type === "message") {
    const m = event.message as MessageView;
    kinds.set(m.id, m.kind);
    if (kinds.size > 500) kinds.delete(kinds.keys().next().value as string);
    key = `${c.magenta("message")} ${c.dim(short(m.id))} ${c.bold(m.kind ?? "")} ${c.cyan(m.from ?? "")} ${c.dim(`"${m.preview}"${m.re ? ` · ${reLine(m.re)}` : ""}`)}`;
  } else if (event.type === "delivery") {
    const d = event.delivery as DeliveryView;
    const kind = kinds.get(d.messageId ?? "");
    key = `${c.cyan("deliver")} ${c.dim(short(d.messageId))} ${kind ? `${c.bold(kind)} ` : ""}→ ${d.to} ${deliveryColor(stateLabel(d))}${d.method ? c.dim(` via ${d.method}`) : ""}`;
  } else if (event.type === "notice") {
    key = `${c.yellow("notice ")} ${String(event.text)}`;
  }
  return key === undefined ? undefined : { text: `${c.dim(clock(now))} ${key}`, key };
}
