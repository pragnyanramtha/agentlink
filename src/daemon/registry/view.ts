import { hostname } from "node:os";
import { homeShort, identityLine, modelShort, sessionTag } from "../../core/identity.ts";
import { type AgentRow, parseJson, toolLabel } from "../types.ts";

export const isLive = (a: Pick<AgentRow, "state">) => a.state === "busy" || a.state === "idle";

export function agentView(a: AgentRow): Record<string, unknown> {
  const adapter = parseJson<Record<string, unknown>>(a.adapter, {});
  const host = hostname();
  const dir = a.cwd ? homeShort(a.cwd) : null;
  return {
    id: a.id,
    name: a.name,
    tool: a.tool,
    harness: toolLabel(a.tool),
    model: a.model,
    modelShort: a.model ? modelShort(a.model) : null,
    title: a.title,
    project: a.project,
    dir,
    host,
    tag: sessionTag(host, a.tool, a.session_id ?? a.id),
    identity: identityLine({
      name: a.name,
      harness: toolLabel(a.tool),
      model: a.model,
      dir,
      branch: a.branch,
      title: a.title,
      host,
    }),
    state: a.state,
    stateAt: a.state_at,
    lastSeenAt: a.last_seen_at,
    sessionId: a.session_id,
    pid: a.pid,
    cwd: a.cwd,
    repo: a.repo_remote ?? a.repo_root,
    branch: a.branch,
    status: a.status_text,
    muted: a.muted === 1,
    capabilities: parseJson(a.capabilities, {}),
    tmux: typeof adapter.tmuxPane === "string" ? adapter.tmuxPane : undefined,
    local: true,
  };
}
