import { hostname } from "node:os";
import { slugify } from "../core/addr.ts";
import { AgentLinkError, notFound } from "../core/errors.ts";
import type { repoInfo } from "../core/git.ts";
import { coversQuery, facetsOf, LIMITS, projectName, sessionTag } from "../core/identity.ts";
import { ulid } from "../core/ids.ts";
import { isAlive } from "../core/proc.ts";
import { safeField } from "../core/sanitize.ts";
import { didYouMean } from "../core/suggest.ts";
import { type DaemonContext, iso } from "./context.ts";
import { holdsRow, identifyCaller, runAncestor } from "./registry/callers.ts";
import { Names } from "./registry/names.ts";
import { RepoCache } from "./registry/repos.ts";
import { agentView, isLive } from "./registry/view.ts";
import {
  type AgentRow,
  type AgentState,
  type CallerInfo,
  type Capabilities,
  parseJson,
} from "./types.ts";

export { holdsRow } from "./registry/callers.ts";
export { agentView, isLive } from "./registry/view.ts";

export interface RegisterInput {
  tool: string;
  sessionId?: string;
  pid?: number;
  pidStart?: string;
  cwd?: string;
  name?: string;
  capabilities?: Capabilities;
  adapter?: Record<string, unknown>;
  state?: AgentState;
  /** Claims from the hook payload or the agent's command line (display and address hints only). */
  model?: string;
  title?: string;
  /** The caller's kernel-verified process chain: a session held by a live process outside it is not reused. */
  chain?: { pid: number; start?: string }[];
}

const OFFLINE_RETENTION_MS = 14 * 24 * 3600_000;
const PIDLESS_STALE_MS = 30 * 60_000;
/** An unchanged state refreshes last_seen_at at most this often (each write is a commit). */
const SEEN_EVERY_MS = 30_000;

export type StateListener = (agent: AgentRow, previous: AgentState) => void;

export class Registry {
  readonly #ctx: DaemonContext;
  readonly #listeners = new Set<StateListener>();
  readonly #repos = new RepoCache();
  readonly #names: Names;
  readonly #claimWarned = new Map<string, number>();

  constructor(ctx: DaemonContext) {
    this.#ctx = ctx;
    this.#names = new Names(ctx, this);
  }

  onStateChange(fn: StateListener): void {
    this.#listeners.add(fn);
  }

  byId(id: string): AgentRow | undefined {
    return this.#ctx.store.get<AgentRow>("SELECT * FROM agents WHERE id = ?", id);
  }

  byName(name: string): AgentRow | undefined {
    return this.#ctx.store.get<AgentRow>("SELECT * FROM agents WHERE name = ?", name.toLowerCase());
  }

  bySession(tool: string, sessionId: string): AgentRow | undefined {
    return this.#ctx.store.get<AgentRow>(
      "SELECT * FROM agents WHERE tool = ? AND session_id = ? ORDER BY last_seen_at DESC LIMIT 1",
      tool,
      sessionId,
    );
  }

  byLivePid(tool: string, pid: number): AgentRow | undefined {
    return this.#ctx.store.get<AgentRow>(
      "SELECT * FROM agents WHERE tool = ? AND pid = ? AND state IN ('busy','idle') ORDER BY last_seen_at DESC LIMIT 1",
      tool,
      pid,
    );
  }

  /** A live agent of any tool for this process and session (one process, several hook configs). */
  byLivePidSession(pid: number, sessionId: string): AgentRow | undefined {
    return this.#ctx.store.get<AgentRow>(
      "SELECT * FROM agents WHERE pid = ? AND session_id = ? AND state IN ('busy','idle') ORDER BY last_seen_at DESC LIMIT 1",
      pid,
      sessionId,
    );
  }

  require(nameOrId: string): AgentRow {
    const agent = this.byName(nameOrId) ?? this.byId(nameOrId);
    if (!agent) {
      const names = this.list({ includeOffline: true }).map((a) => a.name);
      throw new AgentLinkError(
        "not_found",
        `no agent named "${nameOrId}"${didYouMean(nameOrId, names)}; see: agentlink peers --all`,
        404,
      );
    }
    return agent;
  }

  list(opts: { includeOffline?: boolean } = {}): AgentRow[] {
    const where = opts.includeOffline ? "" : "WHERE state IN ('busy','idle')";
    return this.#ctx.store.all<AgentRow>(
      `SELECT * FROM agents ${where} ORDER BY CASE state WHEN 'busy' THEN 0 WHEN 'idle' THEN 1 WHEN 'stale' THEN 2 ELSE 3 END, last_seen_at DESC`,
    );
  }

  register(raw: RegisterInput): { agent: AgentRow; created: boolean; resumed: boolean } {
    const { store } = this.#ctx;
    const now = iso(this.#ctx.now());
    const model = safeField(raw.model, LIMITS.model) ?? undefined;
    const title = safeField(raw.title, LIMITS.title) ?? undefined;
    const input: RegisterInput = { ...raw, model, title };
    // `git` runs outside the transaction (it can take a while on a big or cold repo).
    const repo = input.cwd ? this.#repos.info(input.cwd) : undefined;
    const result = store.tx(() => {
      let existing = input.sessionId ? this.bySession(input.tool, input.sessionId) : undefined;
      let refused: AgentRow | undefined;
      // A session id is only a claim: never move a session away from the live process holding it
      // (without a verified chain, any other claimed pid counts as another process).
      if (
        existing?.pid &&
        existing.pid !== input.pid &&
        (input.chain ? !holdsRow(existing, input.chain) : !!input.pid) &&
        isAlive(existing.pid, existing.pid_start ?? undefined)
      ) {
        refused = existing;
        existing = undefined;
        delete input.sessionId;
      }
      if (!existing && input.pid) existing = this.byLivePid(input.tool, input.pid);
      if (!existing && input.pid) existing = runAncestor(this.#ctx.store, input.tool, input.pid);
      if (refused && !input.chain && existing?.id !== refused.id)
        this.#warnClaim(refused, input.pid);
      const project = input.cwd
        ? (safeField(projectName(repo ?? {}, input.cwd), LIMITS.project) ?? undefined)
        : undefined;
      const place = repo?.root ?? input.cwd;
      const auto = (freeOnly = false) =>
        this.#names.autoName(input.tool, project ?? "agent", repo?.branch, place, model, freeOnly);

      if (existing) {
        const resumed = !isLive(existing);
        this.#update(existing, input, repo, project, now);
        if (input.name && input.name !== existing.name) this.rename(existing.id, input.name);
        else if (!input.name && this.#names.legacy(existing))
          this.#names.renameAuto(existing, auto(true).name);
        return { id: existing.id, created: false, resumed };
      }

      let chosen = input.name ? this.#names.claimUserName(input.name) : auto();
      if (!input.name && !chosen.takeover) {
        // Earlier versions named a tool's first session just `codex`: that agent's mail passes
        // to a new session in the same place, which then gets the new name (the old one stays
        // an alias).
        const legacy = this.byName(slugify(input.tool, 16));
        if (
          legacy &&
          this.#names.legacy(legacy) &&
          this.#names.inheritable(legacy, input.tool, place)
        )
          chosen = { name: chosen.name, takeover: legacy };
      }
      if (chosen.takeover) {
        if (!input.pid) {
          // Never keep the previous session's process: it is gone, and a stale pid would make the
          // new session's own calls look like someone else's.
          this.#ctx.store.run(
            "UPDATE agents SET pid = NULL, pid_start = NULL WHERE id = ?",
            chosen.takeover.id,
          );
        }
        if (
          input.sessionId &&
          chosen.takeover.session_id &&
          input.sessionId !== chosen.takeover.session_id
        ) {
          // A different session taking over an offline agent's name starts with a clean status.
          this.#ctx.store.run(
            "UPDATE agents SET status_text = NULL WHERE id = ?",
            chosen.takeover.id,
          );
        }
        this.#update(chosen.takeover, { ...input, name: undefined }, repo, project, now, true);
        if (chosen.takeover.name !== chosen.name)
          this.#names.renameAuto(chosen.takeover, chosen.name);
        return { id: chosen.takeover.id, created: false, resumed: true };
      }
      const id = ulid();
      store.run(
        `INSERT INTO agents (id, name, name_source, tool, session_id, pid, pid_start, cwd, repo_root, repo_remote,
           branch, model, title, project, state, state_at, capabilities, adapter, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        chosen.name,
        input.name ? "user" : "auto",
        input.tool,
        input.sessionId ?? null,
        input.pid ?? null,
        input.pidStart ?? null,
        input.cwd ?? null,
        repo?.root ?? null,
        repo?.remote ?? null,
        repo?.branch ?? null,
        model ?? null,
        title ?? null,
        project ?? null,
        input.state ?? "idle",
        now,
        JSON.stringify(input.capabilities ?? {}),
        JSON.stringify(input.adapter ?? {}),
        now,
        now,
      );
      return { id, created: true, resumed: false };
    });
    const agent = this.byId(result.id) as AgentRow;
    this.#emit(agent);
    return { agent, created: result.created, resumed: result.resumed };
  }

  /** Logged at most once per agent every 10 minutes (a hook fires on every tool call). */
  #warnClaim(owner: AgentRow, pid: number | undefined): void {
    const last = this.#claimWarned.get(owner.id) ?? 0;
    if (Date.now() - last < 10 * 60_000) return;
    if (this.#claimWarned.size > 1_000) this.#claimWarned.clear();
    this.#claimWarned.set(owner.id, Date.now());
    this.#ctx.log.warn("a caller claimed another live agent's session; refused", {
      agent: owner.name,
      pid,
    });
  }

  /**
   * Reads `cwd`'s repo ahead of a registration without blocking the daemon (`refresh`: unless
   * read within the last minute; else only if never read).
   */
  warmRepo(cwd: string, refresh: boolean): Promise<void> {
    return this.#repos.warm(cwd, refresh);
  }

  /** Whether `cwd` is the place (git repo, else folder) `row` was registered in. */
  samePlace(row: AgentRow, cwd: string | undefined): boolean {
    const place = cwd ? (this.#repos.info(cwd).root ?? cwd) : undefined;
    return !!place && (row.repo_root ?? row.cwd ?? undefined) === place;
  }

  #update(
    row: AgentRow,
    input: RegisterInput,
    repo: ReturnType<typeof repoInfo> | undefined,
    project: string | undefined,
    now: string,
    takeover = false,
  ): void {
    const adapter = takeover
      ? (input.adapter ?? {})
      : { ...parseJson(row.adapter, {}), ...(input.adapter ?? {}) };
    const capabilities = { ...parseJson(row.capabilities, {}), ...(input.capabilities ?? {}) };
    const state = input.state ?? (isLive(row) ? row.state : "idle");
    // Another session taking over the name brings its own model and title.
    const keep = (v: string | null) => (takeover ? null : v);
    this.#ctx.store.run(
      `UPDATE agents SET session_id = COALESCE(?, session_id), pid = COALESCE(?, pid),
         pid_start = CASE WHEN ? IS NULL THEN pid_start ELSE ? END,
         cwd = COALESCE(?, cwd), repo_root = COALESCE(?, repo_root), repo_remote = COALESCE(?, repo_remote),
         branch = COALESCE(?, branch), model = ?, title = ?, project = COALESCE(?, project),
         state = ?, state_at = CASE WHEN state = ? THEN state_at ELSE ? END,
         capabilities = ?, adapter = ?, last_seen_at = ?, stop_blocks = 0
       WHERE id = ?`,
      input.sessionId ?? null,
      input.pid ?? null,
      input.pid ?? null,
      input.pidStart ?? null,
      input.cwd ?? null,
      repo?.root ?? null,
      repo?.remote ?? null,
      repo?.branch ?? null,
      input.model ?? keep(row.model),
      input.title ?? keep(row.title),
      project ?? null,
      state,
      state,
      now,
      JSON.stringify(capabilities),
      JSON.stringify(adapter),
      now,
      row.id,
    );
  }

  /**
   * A headless run's process is this agent from now on: its hooks and CLI calls resolve to it
   * (never to the human). The old session's adapter data (tmux pane, inbox socket) is dropped.
   */
  attachRun(
    agentId: string,
    run: { id: number; pid: number; pidStart?: string; sessionId?: string },
  ): AgentRow {
    const now = iso(this.#ctx.now());
    this.#ctx.store.run(
      `UPDATE agents SET pid = ?, pid_start = ?, session_id = COALESCE(?, session_id), state = 'busy',
         state_at = ?, last_seen_at = ?, adapter = ?, stop_blocks = 0 WHERE id = ?`,
      run.pid,
      run.pidStart ?? null,
      run.sessionId ?? null,
      now,
      now,
      JSON.stringify({ headlessRun: run.id }),
      agentId,
    );
    const agent = this.byId(agentId) as AgentRow;
    this.#emit(agent);
    return agent;
  }

  setSession(agentId: string, sessionId: string): void {
    this.#ctx.store.run("UPDATE agents SET session_id = ? WHERE id = ?", sessionId, agentId);
  }

  /** Records who spawned an agent (spawn depth limits who may spawn further). */
  markSpawned(agentId: string, by: string, depth: number): void {
    this.#ctx.store.run(
      "UPDATE agents SET spawned_by = ?, spawn_depth = ? WHERE id = ?",
      by,
      depth,
      agentId,
    );
  }

  spawnDepth(agentId: string): { by: string | null; depth: number } {
    const row = this.#ctx.store.get<{ spawned_by: string | null; spawn_depth: number }>(
      "SELECT spawned_by, spawn_depth FROM agents WHERE id = ?",
      agentId,
    );
    return { by: row?.spawned_by ?? null, depth: row?.spawn_depth ?? 0 };
  }

  /** A free name for a spawned agent: `<tool>-<folder>`, numbered when taken (never a takeover). */
  freeName(tool: string, cwd: string): string {
    return this.#names.freeName(tool, cwd);
  }

  /** Model and session title can change mid-session; they never rename the agent. */
  setIdentity(agentId: string, claims: { model?: string; title?: string }): AgentRow | undefined {
    const row = this.byId(agentId);
    if (!row) return undefined;
    const model = safeField(claims.model, LIMITS.model) ?? row.model;
    const title = safeField(claims.title, LIMITS.title) ?? row.title;
    if (model === row.model && title === row.title) return row;
    this.#ctx.store.run(
      "UPDATE agents SET model = ?, title = ? WHERE id = ?",
      model,
      title,
      agentId,
    );
    const agent = this.byId(agentId) as AgentRow;
    this.#emit(agent);
    return agent;
  }

  /** Renames an agent. Taking a name held by an offline agent inherits its queued mail. */
  rename(agentId: string, raw: string): AgentRow {
    this.#names.rename(agentId, raw);
    const agent = this.byId(agentId);
    if (!agent) throw notFound(`agent ${agentId}`);
    this.#emit(agent);
    return agent;
  }

  /** Short tag for the agent's current session (`#3f9a` in peers -l). */
  tagOf(a: Pick<AgentRow, "id" | "tool" | "session_id">): string {
    return sessionTag(hostname(), a.tool, a.session_id ?? a.id);
  }

  /**
   * Agents whose facets (tool, project, branch, model, host; title words with `withTitle`) cover
   * `query`. Running agents first: offline ones count only when no running one matches.
   */
  byFacets(query: string, opts: { withTitle?: boolean; tag?: string } = {}): AgentRow[] {
    const all = this.list({ includeOffline: true }).filter(
      (a) =>
        (!opts.tag || this.tagOf(a) === opts.tag) &&
        coversQuery(query, facetsOf({ ...a, host: hostname() }, opts)),
    );
    const live = all.filter(isLive);
    return live.length ? live : all;
  }

  /** An agent by its current name, or by a name it had before a rename. */
  resolveName(name: string): { agent: AgentRow; renamedFrom?: string } | undefined {
    return this.#names.resolveName(name);
  }

  /** Names an agent had before renames (newest first). */
  aliasesOf(agentId: string): string[] {
    return this.#names.aliasesOf(agentId);
  }

  /** Re-checks a live agent's process right away (instead of waiting for the next sweep). */
  refreshLiveness(agent: AgentRow): AgentRow {
    if (isLive(agent) && agent.pid && !isAlive(agent.pid, agent.pid_start ?? undefined)) {
      return this.setState(agent.id, "offline") ?? agent;
    }
    return agent;
  }

  /** Forgets an agent; its undelivered mail expires. */
  remove(agentId: string): void {
    const agent = this.byId(agentId);
    if (!agent) return;
    this.#ctx.store.tx(() => {
      this.#ctx.store.run(
        "UPDATE deliveries SET state = 'expired', note = 'agent unregistered' WHERE to_agent_id = ? AND state IN ('queued','delivered','held')",
        agentId,
      );
      this.#ctx.store.run("DELETE FROM agent_aliases WHERE agent_id = ?", agentId);
      this.#ctx.store.run("DELETE FROM agents WHERE id = ?", agentId);
    });
    this.#ctx.events.publish({
      type: "agent",
      agent: { ...agentView(agent), state: "offline", removed: true },
    });
  }

  setStatus(agentId: string, text: string | null): AgentRow {
    this.#ctx.store.run(
      "UPDATE agents SET status_text = ?, last_seen_at = ? WHERE id = ?",
      text,
      iso(this.#ctx.now()),
      agentId,
    );
    const agent = this.byId(agentId) as AgentRow;
    this.#emit(agent);
    return agent;
  }

  setMuted(agentId: string, muted: boolean): void {
    this.#ctx.store.run("UPDATE agents SET muted = ? WHERE id = ?", muted ? 1 : 0, agentId);
    const agent = this.byId(agentId);
    if (agent) this.#emit(agent);
  }

  setState(agentId: string, state: AgentState): AgentRow | undefined {
    const before = this.byId(agentId);
    if (!before) return undefined;
    const now = iso(this.#ctx.now());
    if (before.state === state) {
      if (this.#ctx.now().getTime() - Date.parse(before.last_seen_at) < SEEN_EVERY_MS)
        return before;
      this.#ctx.store.run("UPDATE agents SET last_seen_at = ? WHERE id = ?", now, agentId);
      return { ...before, last_seen_at: now };
    }
    this.#ctx.store.run(
      "UPDATE agents SET state = ?, state_at = ?, last_seen_at = ? WHERE id = ?",
      state,
      now,
      now,
      agentId,
    );
    const agent = this.byId(agentId) as AgentRow;
    this.#emit(agent);
    for (const fn of this.#listeners) {
      try {
        fn(agent, before.state);
      } catch (error) {
        this.#ctx.log.warn("state listener failed", { error: String(error) });
      }
    }
    return agent;
  }

  setStopBlocks(agentId: string, value: number): void {
    this.#ctx.store.run("UPDATE agents SET stop_blocks = ? WHERE id = ?", value, agentId);
  }

  /** Maps a CLI/MCP caller to the agent it runs inside (nearest registered ancestor). */
  resolveCaller(caller: CallerInfo): AgentRow | undefined {
    return identifyCaller(this.#ctx.store, this, caller);
  }

  /** Marks agents whose process died as offline; prunes long-gone auto-named agents. */
  sweep(): void {
    const now = this.#ctx.now();
    for (const agent of this.#ctx.store.all<AgentRow>(
      "SELECT * FROM agents WHERE state IN ('busy','idle')",
    )) {
      if (agent.pid) {
        if (!isAlive(agent.pid, agent.pid_start ?? undefined)) this.setState(agent.id, "offline");
      } else if (now.getTime() - Date.parse(agent.last_seen_at) > PIDLESS_STALE_MS) {
        this.setState(agent.id, "stale");
      }
    }
    const cutoff = iso(new Date(now.getTime() - OFFLINE_RETENTION_MS));
    this.#ctx.store.run(
      `DELETE FROM agents WHERE state IN ('offline','stale') AND name_source = 'auto' AND last_seen_at < ?
         AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.to_agent_id = agents.id AND d.state IN ('queued','delivered','held'))`,
      cutoff,
    );
  }

  #emit(agent: AgentRow): void {
    this.#ctx.events.publish({ type: "agent", agent: agentView(agent) });
  }
}
