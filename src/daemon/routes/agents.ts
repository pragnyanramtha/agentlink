import { hostname } from "node:os";
import { z } from "zod";
import { AgentLinkError, forbidden, invalid } from "../../core/errors.ts";
import { identityLine, modelShort } from "../../core/identity.ts";
import { isAlive, procCwd, procInfo } from "../../core/proc.ts";
import { scanSecrets } from "../../core/redact.ts";
import { type Route, requireAgent, type Services } from "../http.ts";
import { agentView, isLive } from "../registry.ts";
import { toolLabel } from "../types.ts";
import type { Views } from "./shared.ts";

const RegisterSchema = z.object({
  tool: z.string().min(1).default("generic"),
  sessionId: z.string().optional(),
  pid: z.number().int().positive().optional(),
  pidStart: z.string().optional(),
  cwd: z.string().optional(),
  name: z.string().optional(),
  capabilities: z.record(z.string(), z.boolean()).optional(),
  adapter: z.record(z.string(), z.unknown()).optional(),
  state: z.enum(["busy", "idle"]).optional(),
  model: z.string().max(200).optional(),
  title: z.string().max(400).optional(),
});

export function agentRoutes(route: Route, s: Services, v: Views): void {
  const { registry, mailbox, engine } = s;
  const { selfHandle } = v;

  route("POST", "/v1/agents/register", async (req) => {
    const input = RegisterSchema.parse(req.body);
    if (input.pid && !isAlive(input.pid)) throw invalid(`no running process with pid ${input.pid}`);
    if (req.agent && input.pid && input.pid !== req.agent.pid) {
      throw forbidden(`an agent can only register itself (you are ${req.agent.name})`);
    }
    // The agent's own working directory decides its repo, not the shell that registered it.
    const cwd = (input.pid ? procCwd(input.pid) : undefined) ?? input.cwd;
    if (cwd) await registry.warmRepo(cwd, false);
    // One process, one identity: a second name for a live process would be a look-alike.
    const holder = input.pid
      ? registry.list().find((a) => a.pid === input.pid && isLive(a))
      : undefined;
    if (holder && input.name && holder.name !== input.name.trim().toLowerCase()) {
      throw new AgentLinkError(
        "name_taken",
        `process ${input.pid} is already registered as ${holder.name} (rename it with: agentlink name <new-name> --agent ${holder.name})`,
        409,
      );
    }
    const previous = input.pid ? registry.byLivePid(input.tool, input.pid) : undefined;
    const pidStart = input.pidStart ?? (input.pid ? procInfo(input.pid)?.start : undefined);
    const { agent, created, resumed } = registry.register({
      tool: input.tool,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.pid ? { pid: input.pid } : {}),
      ...(pidStart ? { pidStart } : {}),
      ...(cwd ? { cwd } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.capabilities ? { capabilities: input.capabilities } : {}),
      ...(input.adapter ? { adapter: input.adapter } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.title ? { title: input.title } : {}),
      ...(req.caller.verified ? { chain: req.caller.chain } : {}),
      state: input.state ?? "busy",
    });
    // Does the registering shell belong to the new agent? (Decides the "read your mail" hint.)
    const self = !!input.pid && req.caller.chain.some((p) => p.pid === input.pid);
    const renamedFrom = previous && previous.name !== agent.name ? previous.name : undefined;
    return {
      agent: agentView(agent),
      created,
      resumed,
      self,
      ...(renamedFrom ? { renamedFrom } : {}),
    };
  });

  route("DELETE", "/v1/agents/:name", (req) => {
    const agent = registry.require(req.params.name as string);
    if (req.agent && req.agent.id !== agent.id)
      throw forbidden("agents can only unregister themselves");
    registry.remove(agent.id);
    return { removed: agent.name };
  });

  route("GET", "/v1/agents", (req) => {
    const all = req.query.get("all") === "1";
    const local = registry.list({ includeOffline: all }).map((a) => ({
      ...agentView(a),
      address: `${selfHandle()}/${a.name}`,
      host: hostname(),
      local: true,
      wakeVia: engine.delivererFor(a)?.id ?? null,
    }));
    const remote = (s.team.client?.remoteAgents() ?? [])
      .filter((a) => all || a.state === "busy" || a.state === "idle")
      .map((a) => ({
        id: `${a.deviceId}:${a.name}`,
        name: `${a.member}/${a.name}`,
        member: a.member,
        tool: a.tool,
        harness: toolLabel(a.tool),
        model: a.model ?? null,
        modelShort: a.model ? modelShort(a.model) : null,
        title: a.title ?? null,
        project: a.project ?? null,
        dir: a.project ?? null,
        identity: identityLine({
          name: `${a.member}/${a.name}`,
          harness: toolLabel(a.tool),
          model: a.model ?? null,
          dir: a.project ?? null,
          branch: a.branch ?? null,
          title: a.title ?? null,
          host: a.host ?? null,
        }),
        state: a.state,
        stateAt: a.stateAt ?? a.at,
        lastSeenAt: a.at,
        repo: a.repo ?? null,
        branch: a.branch ?? null,
        status: a.status ?? null,
        muted: false,
        capabilities: {},
        reach: a.reach ?? null,
        address: `${a.member}/${a.name}`,
        host: a.host ?? null,
        tag: a.sid ?? null,
        local: false,
      }));
    return {
      agents: [...local, ...remote],
      paused: mailbox.paused,
      team: mailbox.remote?.teamName ?? null,
      you: { handle: selfHandle(), host: hostname() },
    };
  });

  route("POST", "/v1/agents/rename", (req) => {
    const body = z.object({ name: z.string(), agent: z.string().optional() }).parse(req.body);
    const target = body.agent ? registry.require(body.agent) : requireAgent(req);
    if (req.agent && req.agent.id !== target.id)
      throw forbidden("agents can only rename themselves");
    return { agent: agentView(registry.rename(target.id, body.name)) };
  });

  route("POST", "/v1/agents/status", (req) => {
    const body = z.object({ text: z.string().max(200).nullable() }).parse(req.body);
    // Status text is shown to teammates on other machines.
    const secrets = body.text ? scanSecrets(body.text) : [];
    if (secrets.length) {
      throw invalid(
        `your status looks like it contains a secret (${[...new Set(secrets.map((f) => f.type))].join(", ")})`,
      );
    }
    return { agent: agentView(registry.setStatus(requireAgent(req).id, body.text || null)) };
  });
}
