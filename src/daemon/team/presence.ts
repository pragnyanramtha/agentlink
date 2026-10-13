import type { DeliveryEngine } from "../delivery.ts";
import { isLive, type Registry } from "../registry.ts";
import type { RelayClient } from "../relay-client.ts";
import { type AgentRow, type Capabilities, parseJson } from "../types.ts";

/** What this machine publishes about its agents to the team. */
export function presenceSource(
  registry: Registry,
  engine: DeliveryEngine,
): NonNullable<RelayClient["presenceSource"]> {
  // Recently offline agents are listed too, so teammates can still queue mail for them.
  return () =>
    registry
      .list({ includeOffline: true })
      .filter((a) => isLive(a) || Date.now() - Date.parse(a.last_seen_at) < 7 * 24 * 3600_000)
      .slice(0, 100)
      .map((a) => ({
        name: a.name,
        tool: a.tool,
        state: a.state,
        // Never local paths: the remote URL (if any) and the project's name.
        repo: a.repo_remote,
        project: a.project,
        branch: a.branch,
        model: a.model,
        title: a.title,
        status: a.status_text,
        stateAt: a.state_at,
        reach: reach(engine, a),
        sid: registry.tagOf(a),
        aliases: registry.aliasesOf(a.id),
      }));
}

function reach(engine: DeliveryEngine, a: AgentRow): string {
  const caps = parseJson<Capabilities>(a.capabilities, {});
  const bits: string[] = [];
  const via = engine.delivererFor(a);
  if (caps.push || via?.pushAlways) bits.push("push");
  else if (via || caps.wake) bits.push("wake");
  if (caps.midTurn) bits.push("mid-turn");
  else if (caps.nextTurn) bits.push("next-turn");
  return bits.join(",") || "cli";
}
