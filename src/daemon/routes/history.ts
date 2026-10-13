import { z } from "zod";
import { KindSchema } from "../../core/envelope.ts";
import { type Req, type Route, type Services, viewer } from "../http.ts";
import type { MessageFilter } from "../mailbox.ts";
import type { Views } from "./shared.ts";

export function historyRoutes(route: Route, s: Services, v: Views): void {
  const { ctx, mailbox } = s;
  const { pausedFor } = v;

  // History filters (log, search). Times: ISO (2026-01-31, 2026-01-31T12:00:00Z) or an age (2h).
  const AGE_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;
  const When = z.string().transform((s, c) => {
    const age = /^(\d{1,6})([mhdw])$/.exec(s.trim());
    const ms = age
      ? ctx.now().getTime() - Number(age[1]) * AGE_MS[age[2] as keyof typeof AGE_MS]
      : /^\d{4}-\d{2}-\d{2}/.test(s)
        ? Date.parse(s)
        : Number.NaN;
    const at = new Date(ms);
    if (Number.isNaN(at.getTime())) {
      c.addIssue({
        code: "custom",
        message: "use an ISO time (2026-01-31 or 2026-01-31T12:00:00Z) or an age (30m, 2h, 7d, 1w)",
      });
      return z.NEVER;
    }
    return at.toISOString();
  });
  const FilterSchema = z.object({
    from: z.string().trim().min(1).max(200).optional(),
    to: z.string().trim().min(1).max(200).optional(),
    kind: z
      .string()
      .transform((s) =>
        s
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean),
      )
      .pipe(z.array(KindSchema).min(1))
      .optional(),
    since: When.optional(),
    until: When.optional(),
    thread: z.string().trim().min(1).max(100).optional(),
    repo: z.string().trim().min(1).max(300).optional(),
  });
  const filterOf = (req: Req): MessageFilter => {
    const { kind, thread, ...rest } = FilterSchema.parse(Object.fromEntries(req.query));
    return {
      ...rest,
      ...(kind ? { kinds: kind } : {}),
      ...(thread ? { thread: mailbox.resolveThread(thread, viewer(req)) } : {}),
    };
  };
  const Paging = (max: number, def: number) =>
    z.object({
      limit: z.coerce.number().int().min(1).max(max).default(def),
      offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    });

  route("GET", "/v1/search", (req) => {
    const { q, limit, offset } = Paging(100, 20)
      .extend({ q: z.string().max(500).optional() })
      .parse(Object.fromEntries(req.query));
    if (pausedFor(req)) return { results: [], fts: mailbox.fts, paused: true };
    return {
      results: mailbox.search(viewer(req), filterOf(req), q, limit, offset),
      fts: mailbox.fts,
    };
  });

  route("GET", "/v1/threads", (req) => {
    const q = Paging(100, 20)
      .extend({
        with: z.string().trim().min(1).max(200).optional(),
        open: z.enum(["0", "1", "true", "false"]).optional(),
      })
      .parse(Object.fromEntries(req.query));
    if (pausedFor(req)) return { threads: [], paused: true };
    return {
      threads: mailbox.threads(viewer(req), {
        limit: q.limit,
        offset: q.offset,
        ...(q.with ? { with: q.with } : {}),
        open: q.open === "1" || q.open === "true",
      }),
    };
  });

  route("GET", "/v1/log", (req) => {
    if (pausedFor(req)) return { messages: [], paused: true };
    const limit = Math.min(Number(req.query.get("limit") ?? 30) || 30, 500);
    // In a team, local names are shown as full addresses so a pasted log means the same anywhere.
    const full = (name: string) =>
      mailbox.remote && !name.includes("/") && !name.startsWith("@")
        ? `${mailbox.handle}/${name}`
        : name;
    const visible = mailbox.history(
      viewer(req),
      { ...filterOf(req), mine: req.query.get("mine") === "1" },
      limit,
    );
    return {
      messages: visible.map((m) => {
        const view = mailbox.messageView(m, viewer(req));
        return {
          message: { ...view, from: full(String(view.from)) },
          deliveries: mailbox.deliveriesOf(m.id).map((d) => {
            const dv = mailbox.deliveryView(d);
            return { ...dv, to: full(String(dv.to)) };
          }),
        };
      }),
    };
  });
}
