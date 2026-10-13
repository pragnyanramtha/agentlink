import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NAME_RE } from "../core/addr.ts";
import { type Harness, type HeadlessConfig, MODEL_RE } from "../core/config.ts";
import { WAKE_KINDS } from "../core/envelope.ts";
import { AgentLinkError, forbidden, invalid, limited } from "../core/errors.ts";
import { LIMITS } from "../core/limits.ts";
import { headlessDecision } from "../core/policy.ts";
import { isAlive, procInfo } from "../core/proc.ts";
import { type DaemonContext, iso } from "./context.ts";
import type { DeliveryEngine } from "./delivery.ts";
import { checkRun, runnerBin } from "./headless/allow.ts";
import { postAnswer } from "./headless/answer.ts";
import { launch, runPrompt } from "./headless/launch.ts";
import {
  claudeOpen,
  endGroup,
  type Live,
  readOutput,
  runEnv,
  signalGroup,
} from "./headless/process.ts";
import { type Requester, type RunRow, type RunState, Runs, runRef } from "./headless/runs.ts";
import type { Mailbox, SendResult } from "./mailbox.ts";
import { isLive, type Registry } from "./registry.ts";
import { type Out, RUNNERS } from "./runners/index.ts";
import type { AgentRow, InboxItem, Sender } from "./types.ts";

export type { Requester, RunRow, RunState } from "./headless/runs.ts";
export { parseRunRef, runRef } from "./headless/runs.ts";

const STOP_GRACE_MS = 10_000;

/**
 * Headless runs: resumes an offline agent's own session (claude -p --resume, codex exec resume,
 * opencode run --session) or spawns a new one to handle queued asks, and posts the final answer
 * as the agent's reply. Off by default; a person enables it per CLI and per folder root.
 */
export class Headless {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly #mailbox: Mailbox;
  readonly #runs: Runs;
  readonly #live = new Map<number, Live>();
  /** Runs marked running whose #start has not finished (not in #live yet). */
  readonly #starting = new Set<number>();
  #closed = false;
  engine?: DeliveryEngine;

  constructor(ctx: DaemonContext, registry: Registry, mailbox: Mailbox) {
    this.#ctx = ctx;
    this.#registry = registry;
    this.#mailbox = mailbox;
    this.#runs = new Runs(ctx, registry);
    // Runs a previous daemon left behind: their mail goes back to the queue.
    for (const run of ctx.store.all<RunRow>(
      "SELECT * FROM runs WHERE state IN ('queued','running')",
    )) {
      this.#mailbox.requeue(JSON.parse(run.deliveries ?? "[]"));
      this.#runs.update(run.id, { state: "failed", note: "the daemon restarted during the run" });
    }
  }

  get #cfg(): HeadlessConfig {
    return this.#ctx.config.headless;
  }

  get running(): number {
    return this.#runs.running;
  }

  get(id: number): RunRow {
    return this.#runs.get(id);
  }

  /** The run that is held, queued or running for an agent, if any. */
  activeFor(agentId: string): RunRow | undefined {
    return this.#runs.activeFor(agentId);
  }

  requesterOf(sender: Sender): Requester {
    return sender.kind === "agent"
      ? { addr: sender.agent.name, agentId: sender.agent.id, trust: "local" }
      : { addr: `@${this.#mailbox.handle}`, agentId: null, trust: "user" };
  }

  bin(harness: Harness): string | undefined {
    return runnerBin(this.#cfg, harness);
  }

  /** Throws unless a run of `harness` may start in `dir` now; returns the real directory. */
  #check(harness: string, dir: string | null): string {
    return checkRun(this.#cfg, harness, dir, () => this.#mailbox.paused);
  }

  /** resume: its own session; new: a spawned agent that has no session yet. */
  #mode(agent: AgentRow, harness: Harness): "resume" | "new" | undefined {
    if (agent.session_id)
      return RUNNERS[harness].sessionRe.test(agent.session_id) ? "resume" : undefined;
    return this.#registry.spawnDepth(agent.id).by ? "new" : undefined;
  }

  /**
   * Asks for a run that resumes an offline agent. Starts it (allow), holds it for a person
   * (hold), or throws with the reason. A run already pending for the agent is returned as is.
   */
  request(o: { agent: AgentRow; requester: Requester; trigger?: InboxItem }): RunRow {
    const cwd = this.#check(o.agent.tool, o.agent.cwd);
    const harness = o.agent.tool as Harness;
    const decision = headlessDecision(o.requester.trust, "wake", this.#cfg.from);
    if (decision === "refuse")
      throw forbidden(
        `${o.requester.trust === "local" || o.requester.trust === "user" ? o.requester.addr : `${o.requester.trust} senders`} may not wake agents headlessly here`,
      );
    const active = this.activeFor(o.agent.id);
    if (active) return active;
    const agent = this.#registry.refreshLiveness(o.agent);
    if (isLive(agent)) throw invalid(`${agent.name} is running; messages reach it directly`);
    if (!this.#mode(agent, harness))
      throw invalid(`${agent.name} has no ${harness} session agentlink can resume`);
    // A run asking for another run counts one hop further (runs waking runs stop at the limit).
    const hops = Math.max(o.trigger?.envelope.meta.hops ?? 0, this.#runs.hops(o.requester.agentId));
    if (hops >= LIMITS.maxHops)
      throw limited("hops", `too many hops (${hops}) for another headless run`);
    this.#runs.checkBudgets(agent.id, "wake", o.trigger?.message.thread_id);
    const id = this.#runs.insert({
      agent,
      harness,
      kind: "wake",
      cwd,
      requester: o.requester,
      trigger: o.trigger,
      model: undefined,
      held: decision === "hold",
      hops,
    });
    this.#pump();
    return this.get(id);
  }

  /** Spawns a new agent: registers it, sends it the task as an ask, and runs it. */
  async spawn(
    sender: Sender,
    o: { harness: Harness; cwd: string; name?: string; model?: string; task: string },
  ): Promise<{ agent: AgentRow; run: RunRow; sent: SendResult }> {
    // Registering reads the folder's repo: read it first without blocking the daemon.
    await this.#registry.warmRepo(this.#check(o.harness, o.cwd), false);
    const requester = this.requesterOf(sender);
    const cwd = this.#check(o.harness, o.cwd);
    const decision = headlessDecision(requester.trust, "spawn", this.#cfg.from);
    if (decision === "refuse") throw forbidden(`${requester.addr} may not spawn agents here`);
    const depth = (requester.agentId ? this.#registry.spawnDepth(requester.agentId).depth : 0) + 1;
    if (depth > this.#cfg.maxSpawnDepth)
      throw forbidden("an agent started by spawn cannot spawn others (a person can allow it)");
    if (o.model && !MODEL_RE.test(o.model)) throw invalid(`invalid model name "${o.model}"`);
    const name = o.name?.trim().toLowerCase();
    if (name && !NAME_RE.test(name)) throw invalid(`invalid agent name "${o.name}"`);
    if (name && this.#registry.resolveName(name))
      throw new AgentLinkError(
        "name_taken",
        `there is already an agent named ${name} (resume it with: agentlink wake ${name})`,
        409,
      );
    if (this.#runs.hops(requester.agentId) >= LIMITS.maxHops)
      throw limited("hops", "too many hops for another headless run");
    this.#runs.checkBudgets(undefined, "spawn");
    const { agent } = this.#registry.register({
      tool: o.harness,
      cwd,
      name: name ?? this.#registry.freeName(o.harness, cwd),
      state: "offline",
      ...(o.model ? { model: o.model } : {}),
    });
    this.#registry.markSpawned(agent.id, requester.addr, depth);
    const sent = this.#mailbox.send(sender, { kind: "ask", to: [agent.name], text: o.task });
    const trigger = sent.queued[0];
    const id = this.#runs.insert({
      agent,
      harness: o.harness,
      kind: "spawn",
      cwd,
      requester,
      trigger,
      model: o.model,
      held: decision === "hold",
      hops: trigger?.envelope.meta.hops ?? 0,
    });
    this.#pump();
    return { agent: this.#registry.byId(agent.id) as AgentRow, run: this.get(id), sent };
  }

  /**
   * For mail queued to an offline agent: resumes it headlessly when the mail asks for an answer
   * and policy allows. Returns the note for the sender, or undefined when headless runs are off.
   */
  onOffline(agent: AgentRow, items: InboxItem[]): string | undefined {
    if (!this.#cfg.enabled) return undefined;
    const trigger = items.find(
      (i) =>
        WAKE_KINDS.has(i.message.kind) &&
        i.message.trust !== "external" &&
        (i.envelope.meta.hops ?? 0) < LIMITS.maxHops,
    );
    if (!trigger) return undefined;
    const requester: Requester = {
      addr: trigger.message.from_addr,
      agentId: trigger.message.from_agent_id,
      trust: trigger.message.trust,
    };
    try {
      return this.note(this.request({ agent, requester, trigger }), agent);
    } catch (error) {
      return `queued: ${agent.name} is offline and was not woken (${(error as Error).message}); it gets the message when it is back`;
    }
  }

  /** Sender-facing words for a run. */
  note(run: RunRow, agent: AgentRow): string {
    const how = `${RUNNERS[run.harness].label(run.kind === "wake")}, ${run.profile}, ${runRef(run.id)}`;
    const what = run.kind === "spawn" ? "starting" : "waking";
    if (run.state === "held")
      return `held: ${what} ${agent.name} headlessly needs a person's approval on its machine (${runRef(run.id)}); the message stays queued`;
    if (run.kind === "spawn") return `starting ${agent.name} headlessly (${how})`;
    return `${agent.name} is offline: waking it headlessly (${how})`;
  }

  #pump(): void {
    if (this.#closed || this.#mailbox.paused) return;
    while (this.running < this.#cfg.maxConcurrent) {
      const next = this.#ctx.store.get<RunRow>(
        "SELECT * FROM runs WHERE state = 'queued' ORDER BY id LIMIT 1",
      );
      if (!next) return;
      this.#runs.update(next.id, { state: "running", started_at: iso(this.#ctx.now()) });
      this.#starting.add(next.id);
      void this.#start(next)
        .catch((error) =>
          this.#ctx.log.warn("headless run start failed", {
            run: runRef(next.id),
            error: String(error),
          }),
        )
        .finally(() => this.#starting.delete(next.id));
    }
  }

  #settle(run: RunRow, state: RunState, note: string): void {
    this.#runs.update(run.id, { state, note, ended_at: iso(this.#ctx.now()) });
    this.engine?.refreshPending(run.agent_id);
    this.#pump();
  }

  async #start(run: RunRow): Promise<void> {
    let claimed: number[] = [];
    try {
      let agent = this.#registry.byId(run.agent_id);
      if (!agent) return this.#settle(run, "failed", "the agent was removed");
      const harness = run.harness;
      this.#check(harness, run.cwd);
      const mode = this.#mode(agent, harness);
      if (!mode) throw invalid(`${agent.name} has no session to resume`);
      const bin = this.bin(harness) as string;
      if (
        harness === "claude" &&
        mode === "resume" &&
        (await claudeOpen(
          bin,
          run.cwd,
          agent.session_id as string,
          runEnv(this.#ctx.paths.home, run.id),
        ))
      )
        throw invalid("that Claude Code session is open somewhere else; not resuming it");
      if (this.#closed || this.get(run.id).state !== "running") return;
      // Re-checked right before the spawn: never resume a session that is running.
      agent = this.#registry.refreshLiveness(this.#registry.byId(run.agent_id) ?? agent);
      if (isLive(agent))
        return this.#settle(run, "done", `${agent.name} came back; messages reach it directly`);
      const items = this.#mailbox.pending(agent.id).slice(0, LIMITS.maxInboxBatch);
      if (items.length === 0) return this.#settle(run, "done", "nothing left to deliver");
      const { sessionId, profile, model, argv, env } = launch(
        this.#cfg,
        run,
        mode,
        agent.session_id,
      );
      // Claimed before the spawn, so the session's own start hook doesn't inject them again.
      claimed = items.map((i) => i.delivery.id);
      this.#mailbox.markSeen(claimed, `headless:${harness}`, "delivered");
      const child = spawn(bin, argv, {
        cwd: run.cwd,
        detached: true,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        env: runEnv(this.#ctx.paths.home, run.id, env),
      });
      const pid = child.pid;
      if (!pid) {
        const error = await new Promise<Error>((resolve) => child.once("error", resolve));
        throw new Error(`could not start ${harness}: ${error.message}`);
      }
      // Pre-registered in the same tick as the spawn: the child's first hook or CLI call
      // already resolves to this agent, never to the human.
      const pidStart = procInfo(pid)?.start;
      this.#registry.attachRun(agent.id, {
        id: run.id,
        pid,
        ...(pidStart ? { pidStart } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      this.#runs.update(run.id, {
        pid,
        profile,
        model: model ?? null,
        session_id: sessionId ?? null,
        argv: JSON.stringify([bin, ...argv]),
        deliveries: JSON.stringify(claimed),
      });
      this.#ctx.store.run(
        "INSERT INTO wake_log (agent_id, sender, method, at) VALUES (?, ?, ?, ?)",
        agent.id,
        run.requester,
        `headless:${harness}`,
        iso(this.#ctx.now()),
      );
      child.stdin?.on("error", () => {}); // a CLI that exits early closes its stdin
      const started = this.get(run.id);
      child.stdin?.end(
        runPrompt(agent.name, started.profile, mode, this.#mailbox.render(items, agent.name)),
      );
      this.#watch(started, agent.id, child, pid);
    } catch (error) {
      if (claimed.length) this.#mailbox.requeue(claimed);
      if (!this.#closed) this.#settle(run, "failed", (error as Error).message);
    }
  }

  #watch(run: RunRow, agentId: string, child: ChildProcess, pid: number): void {
    const live: Live = { pid, child, timers: [] };
    this.#live.set(run.id, live);
    child.on("error", (error) =>
      this.#ctx.log.warn("headless run error", { run: runRef(run.id), error: String(error) }),
    );
    live.timers.push(setTimeout(() => this.stop(run.id, "timed out"), this.#cfg.timeoutSec * 1000));
    mkdirSync(this.#runs.logDir, { recursive: true, mode: 0o700 });
    const logPath = join(this.#runs.logDir, `${run.id}.jsonl`);
    writeFileSync(logPath, "", { mode: 0o600 });
    readOutput({
      child,
      pid,
      runner: RUNNERS[run.harness],
      logPath,
      hasSession: !!run.session_id,
      onSession: (sessionId) => {
        this.#registry.setSession(agentId, sessionId);
        this.#runs.update(run.id, { session_id: sessionId });
      },
      onEnd: (out, code, signal, stderr) =>
        this.#ended(run.id, agentId, live, out, code, signal, stderr),
    });
  }

  #ended(
    runId: number,
    agentId: string,
    live: Live,
    out: Out,
    code: number | null,
    signal: NodeJS.Signals | null,
    stderr: string,
  ): void {
    for (const t of live.timers) clearTimeout(t);
    this.#live.delete(runId);
    if (this.#closed) return;
    const run = this.get(runId);
    const claimed = JSON.parse(run.deliveries ?? "[]") as number[];
    const lastErr = stderr.trim().split("\n").pop()?.slice(0, 300);
    const failed = !!live.stopping || code !== 0 || !!out.error;
    let resultId: string | undefined;
    if (!failed && out.text?.trim()) {
      resultId = this.#answer(run, agentId, out.text.trim());
      this.#mailbox.markSeen(claimed, `headless:${run.harness}`);
    } else if (failed || !out.started) {
      // Stopped, failed or never started: no answer, so the mail waits for its next session.
      this.#mailbox.requeue(claimed);
    }
    const state: RunState = live.stopping ? "stopped" : failed ? "failed" : "done";
    this.#runs.update(runId, {
      state,
      ended_at: iso(this.#ctx.now()),
      exit_code: code,
      signal,
      cost_usd: out.costUsd ?? null,
      tokens_in: out.tokensIn ?? null,
      tokens_out: out.tokensOut ?? null,
      denials: out.denials ?? null,
      result_id: resultId ?? null,
      note:
        live.stopping ??
        out.error?.slice(0, 300) ??
        (failed ? lastErr || `exited with ${code ?? signal}` : null) ??
        (out.text ? null : "no answer in the output"),
    });
    const agent = this.#registry.byId(agentId);
    if (agent && isLive(agent) && (agent.pid === live.pid || !agent.pid || !isAlive(agent.pid)))
      this.#registry.setState(agentId, "offline");
    this.engine?.refreshPending(agentId);
    this.#pump();
  }

  #answer(run: RunRow, agentId: string, text: string): string | undefined {
    const agent = this.#registry.byId(agentId);
    if (!agent) return undefined;
    return postAnswer(
      { ctx: this.#ctx, mailbox: this.#mailbox, engine: this.engine },
      run,
      agent,
      text,
    );
  }

  /** SIGINT, then SIGTERM after 10s, then SIGKILL to the whole process group. */
  stop(id: number, why: string): RunRow {
    const run = this.get(id);
    const live = this.#live.get(id);
    if (run.state === "held" || run.state === "queued" || (run.state === "running" && !live)) {
      this.#runs.update(id, {
        state: run.state === "held" ? "denied" : "stopped",
        note: why,
        ended_at: iso(this.#ctx.now()),
      });
      return this.get(id);
    }
    if (live && !live.stopping) {
      live.stopping = why;
      signalGroup(live.pid, "SIGINT");
      live.timers.push(
        setTimeout(() => signalGroup(live.pid, "SIGTERM"), STOP_GRACE_MS),
        setTimeout(() => signalGroup(live.pid, "SIGKILL"), 2 * STOP_GRACE_MS),
      );
    }
    return this.get(id);
  }

  /** agentlink pause: no new runs start and running ones are interrupted. */
  pauseAll(): void {
    for (const run of this.#ctx.store.all<RunRow>("SELECT * FROM runs WHERE state = 'running'"))
      this.stop(run.id, "agentlink was paused");
  }

  resume(): void {
    this.#pump();
  }

  /** A person approves or denies a held run (the human-only approvals path). */
  decide(id: number, decision: "approve" | "deny", by: string): RunRow {
    const run = this.get(id);
    if (run.state !== "held") throw invalid(`${runRef(id)} is ${run.state}, not held`);
    if (decision === "deny") {
      this.#runs.update(id, {
        state: "denied",
        note: `denied by ${by}`,
        ended_at: iso(this.#ctx.now()),
      });
    } else {
      this.#runs.update(id, { state: "queued", note: `approved by ${by}` });
      this.#pump();
    }
    return this.get(id);
  }

  list(opts: { agentId?: string; viewer?: string; limit: number; state?: string }): RunRow[] {
    return this.#runs.list(opts);
  }

  /** Compact view (GET /v1/runs). */
  view(r: RunRow): Record<string, unknown> {
    return this.#runs.view(r);
  }

  /** Held runs in the shape of held messages (GET /v1/approvals; approve R12). */
  approvals(): Record<string, unknown>[] {
    return this.#runs.approvals();
  }

  /**
   * Daemon shutdown: interrupt runs (SIGTERM, then SIGKILL); their mail goes back to the queue.
   * Runs still starting never spawn. Resolves when the runs' processes are gone.
   */
  close(): Promise<void> {
    this.#closed = true;
    const stopped = {
      state: "stopped",
      note: "the daemon stopped",
      ended_at: iso(this.#ctx.now()),
    };
    const ended: Promise<void>[] = [];
    for (const [id, live] of this.#live) {
      for (const t of live.timers) clearTimeout(t);
      ended.push(endGroup(live.pid, false));
      this.#mailbox.requeue(JSON.parse(this.get(id).deliveries ?? "[]"));
      this.#runs.update(id, stopped);
    }
    for (const id of this.#starting) if (!this.#live.has(id)) this.#runs.update(id, stopped);
    this.#live.clear();
    return Promise.all(ended).then(() => undefined);
  }
}
