import { hostname } from "node:os";
import { z } from "zod";
import { loadConfig } from "../../core/config.ts";
import { invalid } from "../../core/errors.ts";
import { PROTOCOL_VERSION, VERSION } from "../../version.ts";
import { type Route, requireHuman, type Services, viewer } from "../http.ts";
import { agentView } from "../registry.ts";
import type { Views } from "./shared.ts";

export function metaRoutes(route: Route, s: Services, v: Views, shutdown: () => void): void {
  const { ctx, registry, mailbox } = s;
  const { selfHandle } = v;

  route("GET", "/v1/health", () => ({
    ok: true,
    version: VERSION,
    protocol: PROTOCOL_VERSION,
    pid: process.pid,
    home: ctx.paths.home,
    handle: ctx.config.handle,
    paused: mailbox.paused,
    agents: registry.list().length,
  }));

  route("GET", "/v1/whoami", (req) => ({
    agent: req.agent
      ? { ...agentView(req.agent), address: `${selfHandle()}/${req.agent.name}` }
      : null,
    handle: selfHandle(),
    host: hostname(),
    team: mailbox.remote?.teamName ?? null,
    paused: mailbox.paused,
  }));

  route("POST", "/v1/config/reload", (req) => {
    requireHuman(req, false);
    const before = ctx.config.handle;
    ctx.config = loadConfig(ctx.paths);
    return { handle: ctx.config.handle, changed: before !== ctx.config.handle };
  });

  route("GET", "/v1/overview", (req) => {
    const count = (sql: string) => ctx.store.get<{ n: number }>(sql)?.n ?? 0;
    const tally = (states: string[]) => {
      const out = { busy: 0, idle: 0, offline: 0 };
      for (const st of states) out[st === "busy" || st === "idle" ? st : "offline"] += 1;
      return out;
    };
    const team = s.team.status().team as
      | { name: string; relay: string; connected: boolean }
      | null
      | undefined;
    const members = s.team.client?.members() ?? [];
    const page = (pragma: string) =>
      Number(Object.values(ctx.store.get(`PRAGMA ${pragma}`) ?? {})[0] ?? 0);
    return {
      version: VERSION,
      pid: process.pid,
      handle: selfHandle(),
      host: hostname(),
      paused: mailbox.paused,
      team: team
        ? {
            name: team.name,
            relay: team.relay,
            connected: team.connected,
            members: new Set(members.map((m) => m.handle)).size,
            membersOnline: new Set(members.filter((m) => m.online).map((m) => m.handle)).size,
          }
        : null,
      agents: {
        local: tally(registry.list({ includeOffline: true }).map((a) => a.state)),
        remote: tally((s.team.client?.remoteAgents() ?? []).map((a) => String(a.state))),
      },
      ...mailbox.counts(viewer(req)),
      ...(req.agent
        ? {}
        : {
            held:
              count(
                "SELECT COUNT(*) AS n FROM deliveries WHERE state = 'held' AND COALESCE(method, '') <> 'relay'",
              ) + count("SELECT COUNT(*) AS n FROM runs WHERE state = 'held'"),
          }),
      outbox: count("SELECT COUNT(*) AS n FROM outbox"),
      db: {
        messages: count("SELECT COUNT(*) AS n FROM messages"),
        bytes: page("page_count") * page("page_size"),
      },
    };
  });

  route("POST", "/v1/prune", (req) => {
    requireHuman(req);
    const body = z
      .object({
        olderThanMs: z
          .number()
          .int()
          .min(3_600_000)
          .max(100 * 365 * 86_400_000),
        dryRun: z.boolean().default(false),
      })
      .parse(req.body);
    return mailbox.prune(body.olderThanMs, body.dryRun);
  });

  route("POST", "/v1/notify/test", (req) => {
    requireHuman(req, false);
    return s.notifier.test();
  });

  route("POST", "/v1/shutdown", (req) => {
    requireHuman(req, false);
    setTimeout(shutdown, 50);
    return { ok: true };
  });

  // A person at a terminal (like approvals) gets a one-time link into the local web UI.
  route("POST", "/v1/ui/session", (req) => {
    requireHuman(req);
    const body = z
      .object({ port: z.number().int().min(1024).max(65535).optional() })
      .parse(req.body);
    if (!s.ui) throw invalid("the web UI is not available in this daemon");
    return s.ui.session(body.port);
  });
}
