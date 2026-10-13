import { AgentLinkError } from "../../core/errors.ts";
import { ancestry } from "../../core/proc.ts";
import type { Store } from "../store/db.ts";
import type { AgentRow, CallerInfo } from "../types.ts";

/** Whether a process in `chain` is the one recorded for `row` (same pid, not a reused one). */
export const holdsRow = (
  row: Pick<AgentRow, "pid" | "pid_start">,
  chain: { pid: number; start?: string }[],
) =>
  chain.some((p) => p.pid === row.pid && (!row.pid_start || !p.start || p.start === row.pid_start));

export interface CallerLookup {
  byId(id: string): AgentRow | undefined;
  byName(name: string): AgentRow | undefined;
  require(nameOrId: string): AgentRow;
  resolveName(name: string): { agent: AgentRow; renamedFrom?: string } | undefined;
}

/**
 * Which agent is calling. With a verified caller, identity comes only from the process tree:
 * `--as` is for humans acting for a hook-less agent, and AGENTLINK_AGENT must match the tree.
 */
export function identifyCaller(
  store: Store,
  agents: CallerLookup,
  caller: CallerInfo,
): AgentRow | undefined {
  const fromTree = fromChain(store, caller.chain);
  if (caller.verified) {
    if (caller.as) {
      const target = agents.resolveName(caller.as)?.agent ?? agents.require(caller.as);
      // --as is for a person acting for a hook-less agent: a terminal, not some background process.
      if (!fromTree && !caller.tty) {
        throw new AgentLinkError(
          "forbidden",
          "--as works only from a terminal (a person acting for a hook-less agent)",
          403,
        );
      }
      if (fromTree && fromTree.id !== target.id) {
        throw new AgentLinkError(
          "forbidden",
          `an agent cannot act as another agent (you are ${fromTree.name})`,
          403,
        );
      }
      return target;
    }
    return fromTree;
  }
  if (caller.as) return agents.require(caller.as);
  if (caller.envAgent) {
    const agent = agents.byId(caller.envAgent) ?? agents.byName(caller.envAgent);
    if (agent) return agent;
  }
  return fromTree;
}

function fromChain(store: Store, chain: CallerInfo["chain"]): AgentRow | undefined {
  const caller = { chain };
  const pids = caller.chain.map((p) => p.pid).filter((p) => Number.isInteger(p) && p > 1);
  if (pids.length === 0) return undefined;
  const rows = store.all<AgentRow>(
    `SELECT * FROM agents WHERE pid IN (${pids.map(() => "?").join(",")}) ORDER BY last_seen_at DESC`,
    ...pids,
  );
  for (const proc of caller.chain) {
    const match = rows.find(
      (r) => r.pid === proc.pid && (!r.pid_start || !proc.start || r.pid_start === proc.start),
    );
    if (match) return match;
  }
  return undefined;
}

/**
 * A process started by a headless run (a CLI that re-executes its native binary) belongs to
 * that run's agent, so its hooks don't register a second agent.
 */
export function runAncestor(store: Store, tool: string, pid: number): AgentRow | undefined {
  const rows = store.all<AgentRow>(
    `SELECT * FROM agents WHERE tool = ? AND state IN ('busy','idle') AND adapter LIKE '%"headlessRun"%'`,
    tool,
  );
  if (rows.length === 0) return undefined;
  const chain = ancestry(pid);
  return rows.find((r) =>
    chain.some((p) => p.pid === r.pid && (!r.pid_start || !p.start || p.start === r.pid_start)),
  );
}
