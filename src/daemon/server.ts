import { createServer, type Server } from "node:http";
import { z } from "zod";
import { AgentLinkError } from "../core/errors.ts";
import { createCallerVerifier, parseCaller } from "./caller.ts";
import { type Dispatch, type Handler, readBody, type Services, STREAM } from "./http.ts";
import { adapterRoutes } from "./routes/adapters.ts";
import { adminRoutes } from "./routes/admin.ts";
import { agentRoutes } from "./routes/agents.ts";
import { claimRoutes } from "./routes/claims.ts";
import { eventRoutes } from "./routes/events.ts";
import { headlessRoutes } from "./routes/headless.ts";
import { historyRoutes } from "./routes/history.ts";
import { messagingRoutes } from "./routes/messaging.ts";
import { metaRoutes } from "./routes/meta.ts";
import { createViews } from "./routes/shared.ts";
import { teamRoutes } from "./routes/team.ts";
import type { AgentRow } from "./types.ts";

export type { Dispatch, Services } from "./http.ts";

export function createDaemonServer(
  s: Services,
  shutdown: () => void,
): Server & { dispatch: Dispatch } {
  const { ctx, registry } = s;
  const routes: { method: string; re: RegExp; keys: string[]; handler: Handler }[] = [];
  const route = (method: string, pattern: string, handler: Handler) => {
    const keys: string[] = [];
    const re = new RegExp(
      `^${pattern.replace(/:([a-zA-Z]+)/g, (_, k: string) => {
        keys.push(k);
        return "([^/]+)";
      })}$`,
    );
    routes.push({ method, re, keys, handler });
  };

  const views = createViews(s);
  metaRoutes(route, s, views, shutdown);
  agentRoutes(route, s, views);
  teamRoutes(route, s);
  messagingRoutes(route, s, views);
  historyRoutes(route, s, views);
  eventRoutes(route, s, views);
  claimRoutes(route, s);
  adminRoutes(route, s, views);
  headlessRoutes(route, s, views);
  adapterRoutes(route, s);

  // ------------------------------------------------------------------ dispatch
  const verifyCaller = createCallerVerifier(s);

  const dispatch: Dispatch = async (raw, res, url, as) => {
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    const match = routes
      .filter((r) => r.method === raw.method)
      .map((r) => ({ r, m: r.re.exec(url.pathname) }))
      .find((x) => x.m);
    const send = (status: number, payload: unknown) => {
      if (res.headersSent) return;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (!match?.m)
      return send(404, { error: { code: "no_route", message: `${raw.method} ${url.pathname}` } });
    try {
      const caller =
        as?.caller ?? (await verifyCaller(raw, parseCaller(raw.headers["x-agentlink-caller"])));
      const skipCaller =
        !!as ||
        url.pathname === "/v1/health" ||
        url.pathname.startsWith("/v1/hooks/") ||
        url.pathname.startsWith("/v1/adapters/");
      let agent: AgentRow | undefined;
      if (!skipCaller) {
        agent = registry.resolveCaller(caller);
        // Agents with hooks report busy/idle themselves; hook-less ones stay as registered.
        if (
          agent &&
          agent.tool !== "generic" &&
          (agent.state === "offline" ||
            agent.state === "stale" ||
            (agent.state === "idle" && raw.method !== "GET"))
        ) {
          agent = registry.setState(agent.id, "busy") ?? agent;
        }
      }
      const params = Object.fromEntries(
        match.r.keys.map((k, i) => [k, decodeURIComponent(match.m?.[i + 1] ?? "")]),
      );
      const body = as ? as.body : raw.method === "GET" ? {} : await readBody(raw);
      const out = await match.r.handler({
        method: raw.method ?? "GET",
        path: url.pathname,
        params,
        query: url.searchParams,
        body,
        caller,
        ...(agent ? { agent } : {}),
        signal: controller.signal,
        raw,
        res,
      });
      if (out !== STREAM) send(200, out ?? {});
    } catch (error) {
      if (error instanceof AgentLinkError) {
        send(error.status, {
          error: { code: error.code, message: error.message, details: error.details },
        });
      } else if (error instanceof z.ZodError) {
        send(400, {
          error: {
            code: "invalid",
            message: error.issues
              .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
              .join("; "),
          },
        });
      } else {
        ctx.log.error("request failed", {
          path: url.pathname,
          error: String((error as Error).stack ?? error),
        });
        send(500, {
          error: { code: "internal", message: String((error as Error).message ?? error) },
        });
      }
    }
  };
  const server = createServer((raw, res) =>
    dispatch(raw, res, new URL(raw.url ?? "/", "http://agentlink")),
  );
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  return Object.assign(server, { dispatch });
}
