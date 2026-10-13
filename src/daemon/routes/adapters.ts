import { z } from "zod";
import { getRuntime } from "../../adapters/runtime.ts";
import { forbidden, invalid } from "../../core/errors.ts";
import { HookRequestSchema } from "../hooks.ts";
import type { Route, Services } from "../http.ts";
import type { AgentRow } from "../types.ts";

export function adapterRoutes(route: Route, s: Services): void {
  const { ctx, registry, engine } = s;

  route("POST", "/v1/hooks/:tool/:event", async (req) => {
    const tool = req.params.tool as string;
    const event = req.params.event as string;
    if (!s.hooks.isEvent(event)) throw invalid(`unknown hook event "${event}"`);
    const body = HookRequestSchema.parse(req.body);
    // Registering reads the agent's repo with `git` (slow on a big or cold repo): read it here,
    // without blocking the daemon, when a session starts or the folder is new to it.
    const cwd = getRuntime(tool)?.parse(event, body.payload).cwd ?? body.env.cwd;
    if (cwd) await registry.warmRepo(cwd, event === "session-start");
    // A verified caller's real process tree replaces whatever the hook process claimed.
    const { undo, ...out } = s.hooks.handle(
      tool,
      event,
      req.caller.verified ? { ...body, chain: req.caller.chain, verified: true } : body,
    );
    if (undo) {
      // The hook gave up (timed out) before the answer arrived: its mail stays queued.
      const revert = () => {
        try {
          undo();
          ctx.log.info("hook left before its answer; its mail stays queued", { tool, event });
        } catch (error) {
          ctx.log.warn("could not requeue a hook's mail", { error: String(error) });
        }
      };
      // A write to a hook that left fails with EPIPE, yet `finish` (and writableFinished) can
      // still come first: the socket's error decides.
      let sent = false;
      if (req.signal.aborted) revert();
      else {
        req.res.once("finish", () => {
          sent = true;
        });
        req.res.once("close", () => (!sent || req.raw.socket.errored) && revert());
      }
    }
    return out;
  });

  route("GET", "/v1/adapters/opencode/poll", async (req) => {
    const agent = registry.require(req.query.get("agent") ?? "");
    if (req.caller.verified && agent.pid && !req.caller.chain.some((p) => p.pid === agent.pid)) {
      throw forbidden("only the OpenCode process that owns this agent can poll its messages");
    }
    const timeoutMs = Math.min(Number(req.query.get("timeoutMs") ?? 25_000) || 25_000, 60_000);
    registry.setState(
      agent.id,
      agent.state === "offline" || agent.state === "stale" ? "idle" : agent.state,
    );
    setImmediate(() => engine.maybeWake(registry.byId(agent.id) as AgentRow));
    const push = await s.opencode.poll(agent.id, timeoutMs, req.signal);
    return { push };
  });

  route("POST", "/v1/adapters/opencode/ack", (req) => {
    const body = z.object({ token: z.string(), ok: z.boolean().default(true) }).parse(req.body);
    return { ok: s.opencode.ack(body.token, body.ok) };
  });
}
