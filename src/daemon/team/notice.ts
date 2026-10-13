import { safeField } from "../../core/sanitize.ts";
import type { DaemonContext } from "../context.ts";
import type { Mailbox } from "../mailbox.ts";
import { isLive, type Registry } from "../registry.ts";
import type { RelayClient } from "../relay-client.ts";
import type { TeamState } from "../team.ts";

export type TeamChange = "created" | "joined" | "left" | "relay";

export interface NoticeDeps {
  ctx: DaemonContext;
  registry: Registry;
  mailbox: Mailbox;
  client: () => RelayClient | undefined;
}

/**
 * Tells running agents about this machine's team change at their next hook (an `info` notice
 * never wakes anyone). Teammates' agents are listed once their presence arrives (≤1.5s).
 */
export function announce(deps: NoticeDeps, change: TeamChange, team: TeamState): void {
  notice(deps, change, team).catch((error) =>
    deps.ctx.log.warn("team notice failed", { error: String(error) }),
  );
}

async function notice(deps: NoticeDeps, change: TeamChange, team: TeamState) {
  const { registry, mailbox } = deps;
  const client = deps.client();
  // Agents that start later learn their address at session start.
  const ids = registry
    .list()
    .filter(isLive)
    .map((a) => a.id);
  if (ids.length === 0) return;
  if (change === "joined" && client) {
    const deadline = Date.now() + 1_500;
    const others = () => client.members().filter((m) => !m.self);
    while (
      others().some((m) => m.online) &&
      client.remoteAgents().length === 0 &&
      Date.now() < deadline
    )
      await new Promise((r) => setTimeout(r, 50));
    if (deps.client() !== client) return;
  }
  const name = (s: unknown) => safeField(s, 64) ?? "?";
  const teamName = name(team.teamName);
  const remote = (client?.remoteAgents() ?? []).map((a) => `${name(a.member)}/${name(a.name)}`);
  const mates = [...new Set((client?.members() ?? []).filter((m) => !m.self).map((m) => m.handle))];
  const teammates = remote.length
    ? ` Teammates' agents: ${remote.slice(0, 6).join(", ")}${remote.length > 6 ? ", …" : ""} (all: agentlink peers).`
    : mates.length
      ? ` Teammates: ${mates
          .slice(0, 6)
          .map((h) => `@${name(h)}`)
          .join(", ")} (their agents: agentlink peers).`
      : "";
  for (const agent of ids.map((id) => registry.byId(id)).filter((a) => !!a)) {
    const me = `${team.handle}/${agent.name}`;
    const text =
      change === "left"
        ? `agentlink: this machine left team ${teamName}; agents on other machines can no longer reach you (you are still ${agent.name} here).`
        : change === "relay"
          ? `agentlink: this machine now reaches team ${teamName} through ${safeField(team.relay, 200)}; you are still ${me}.`
          : `agentlink: this machine ${change} team ${teamName} as @${team.handle}; agents on other machines ${change === "joined" ? "now reach" : "will reach"} you as ${me}.${teammates} No restart needed.`;
    mailbox.notify(agent, text);
  }
}
