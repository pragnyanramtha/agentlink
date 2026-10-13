import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Harness, HeadlessConfig, Profile } from "../../core/config.ts";
import { limited, notFound } from "../../core/errors.ts";
import { homeShort } from "../../core/identity.ts";
import type { Trust } from "../../core/policy.ts";
import { type DaemonContext, iso } from "../context.ts";
import type { Registry } from "../registry.ts";
import { RUNNERS } from "../runners/index.ts";
import type { AgentRow, InboxItem } from "../types.ts";

export type RunState = "held" | "queued" | "running" | "done" | "failed" | "stopped" | "denied";

export interface RunRow {
  id: number;
  agent_id: string;
  harness: Harness;
  kind: "wake" | "spawn";
  profile: Profile;
  model: string | null;
  state: RunState;
  requester: string;
  requester_agent_id: string | null;
  trust: Trust;
  trigger_id: string | null;
  thread_id: string | null;
  hops: number;
  cwd: string;
  session_id: string | null;
  argv: string | null;
  pid: number | null;
  deliveries: string | null;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  exit_code: number | null;
  signal: string | null;
  cost_usd: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  denials: number | null;
  result_id: string | null;
  note: string | null;
}

/** Who asked for a run, as the daemon verified it (never taken from a message body). */
export interface Requester {
  addr: string;
  agentId: string | null;
  trust: Trust;
}

export const runRef = (id: number) => `R${id}`;
/** "R12", "r12" or "12". */
export const parseRunRef = (ref: string): number | undefined =>
  /^r?\d{1,12}$/i.test(ref.trim()) ? Number(ref.trim().replace(/^r/i, "")) : undefined;

/** The runs table: each run's row, the hourly budgets counted from it, and its views. */
export class Runs {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly logDir: string;

  constructor(ctx: DaemonContext, registry: Registry) {
    this.#ctx = ctx;
    this.#registry = registry;
    this.logDir = join(ctx.paths.home, "runs");
  }

  get #cfg(): HeadlessConfig {
    return this.#ctx.config.headless;
  }

  get running(): number {
    return (
      this.#ctx.store.get<{ n: number }>("SELECT COUNT(*) AS n FROM runs WHERE state = 'running'")
        ?.n ?? 0
    );
  }

  get(id: number): RunRow {
    const run = this.#ctx.store.get<RunRow>("SELECT * FROM runs WHERE id = ?", id);
    if (!run) throw notFound(`run ${runRef(id)}`);
    return run;
  }

  /** The run that is held, queued or running for an agent, if any. */
  activeFor(agentId: string): RunRow | undefined {
    return this.#ctx.store.get<RunRow>(
      "SELECT * FROM runs WHERE agent_id = ? AND state IN ('held','queued','running') ORDER BY id DESC LIMIT 1",
      agentId,
    );
  }

  /** Hops of the run `agentId` is in right now, plus one (0 outside runs). */
  hops(agentId: string | null): number {
    if (!agentId) return 0;
    const h = this.#ctx.store.get<{ h: number | null }>(
      "SELECT MAX(hops) AS h FROM runs WHERE agent_id = ? AND state = 'running'",
      agentId,
    )?.h;
    return h == null ? 0 : h + 1;
  }

  checkBudgets(agentId: string | undefined, kind: "wake" | "spawn", thread?: string | null) {
    const cfg = this.#cfg;
    const since = iso(new Date(this.#ctx.now().getTime() - 3600_000));
    const count = (where: string, ...params: string[]) =>
      this.#ctx.store.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM runs WHERE state != 'denied' AND ${where}`,
        ...params,
      )?.n ?? 0;
    const over = (used: number, limit: number, what: string) => {
      if (used >= limit)
        throw limited("headless_budget", `headless ${what} used up (${used}/${limit})`);
    };
    if (agentId)
      over(
        count("created_at > ? AND agent_id = ?", since, agentId),
        cfg.perAgentPerHour,
        "runs per agent and hour",
      );
    over(count("created_at > ?", since), cfg.globalPerHour, "runs per hour");
    if (kind === "spawn")
      over(count("created_at > ? AND kind = 'spawn'", since), cfg.spawnPerHour, "spawns per hour");
    if (thread) over(count("thread_id = ?", thread), cfg.perThreadRuns, "runs per conversation");
  }

  insert(r: {
    agent: AgentRow;
    harness: Harness;
    kind: "wake" | "spawn";
    cwd: string;
    requester: Requester;
    trigger: InboxItem | undefined;
    model: string | undefined;
    held: boolean;
    hops: number;
  }): number {
    return this.#ctx.store.run(
      `INSERT INTO runs (agent_id, harness, kind, profile, model, state, requester, requester_agent_id, trust,
         trigger_id, thread_id, hops, cwd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.agent.id,
      r.harness,
      r.kind,
      this.#cfg.runners[r.harness]?.profile ?? "read-only",
      r.model ?? null,
      r.held ? "held" : "queued",
      r.requester.addr,
      r.requester.agentId,
      r.requester.trust,
      r.trigger?.message.id ?? null,
      r.trigger?.message.thread_id ?? null,
      r.hops,
      r.cwd,
      iso(this.#ctx.now()),
    ).lastInsertRowid;
  }

  update(id: number, fields: Partial<Record<keyof RunRow, string | number | null>>): void {
    const keys = Object.keys(fields);
    this.#ctx.store.run(
      `UPDATE runs SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`,
      ...keys.map((k) => fields[k as keyof RunRow] ?? null),
      id,
    );
  }

  list(opts: { agentId?: string; viewer?: string; limit: number; state?: string }): RunRow[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const and = (clause: string, ...values: string[]) => {
      where.push(clause);
      params.push(...values);
    };
    if (opts.agentId) and("agent_id = ?", opts.agentId);
    if (opts.state) and("state = ?", opts.state);
    if (opts.viewer) and("(agent_id = ? OR requester_agent_id = ?)", opts.viewer, opts.viewer);
    return this.#ctx.store.all<RunRow>(
      `SELECT * FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
      ...params,
      opts.limit,
    );
  }

  /** Compact view (GET /v1/runs). */
  view(r: RunRow): Record<string, unknown> {
    const log = join(this.logDir, `${r.id}.jsonl`);
    return {
      id: runRef(r.id),
      agent: this.#registry.byId(r.agent_id)?.name ?? r.agent_id,
      harness: r.harness,
      kind: r.kind,
      profile: r.profile,
      model: r.model,
      state: r.state,
      requester: r.requester,
      trigger: r.trigger_id,
      thread: r.thread_id,
      cwd: r.cwd,
      sessionId: r.session_id,
      argv: r.argv ? JSON.parse(r.argv) : null,
      pid: r.pid,
      createdAt: r.created_at,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      exitCode: r.exit_code,
      signal: r.signal,
      costUsd: r.cost_usd,
      tokens:
        r.tokens_in == null && r.tokens_out == null ? null : { in: r.tokens_in, out: r.tokens_out },
      denials: r.denials,
      result: r.result_id,
      note: r.note,
      log: existsSync(log) ? log : null,
    };
  }

  /** Held runs in the shape of held messages (GET /v1/approvals; approve R12). */
  approvals(): Record<string, unknown>[] {
    return this.list({ state: "held", limit: 100 }).map((r) => {
      const agent = this.#registry.byId(r.agent_id);
      const trigger = r.trigger_id
        ? this.#ctx.store.get<{ preview: string }>(
            "SELECT preview FROM messages WHERE id = ?",
            r.trigger_id,
          )
        : undefined;
      return {
        delivery: { id: runRef(r.id), to: agent?.name ?? r.agent_id, state: "held" },
        message: {
          id: runRef(r.id),
          kind: `headless ${r.kind}`,
          from: r.requester,
          createdAt: r.created_at,
          thread: r.thread_id,
        },
        text: `${r.kind === "spawn" ? "Spawn" : "Resume"} ${agent?.name ?? "?"} headlessly: ${RUNNERS[r.harness].label(r.kind === "wake")} (${r.profile}) in ${homeShort(r.cwd)}${trigger ? `, for: "${trigger.preview}"` : ""}`,
        run: this.view(r),
      };
    });
  }
}
