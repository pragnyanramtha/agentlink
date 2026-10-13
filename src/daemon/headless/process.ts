import { type ChildProcess, execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { type Out, obj, type Runner } from "../runners/index.ts";
import { runRef } from "./runs.ts";

const MAX_LOG = 1024 * 1024;
/** After a run's CLI exited (or the daemon stops): SIGTERM to its group, SIGKILL after this. */
const EXIT_GRACE_MS = 3_000;
/** Inherited from whoever started the daemon, but wrong for a separate session. */
const STRIP_ENV =
  /^(CLAUDECODE|CLAUDE_CODE_(ENTRYPOINT|MESSAGING_SOCKET|SSE_PORT)|CLAUDE_ENV_FILE|CODEX_THREAD_ID|CODEX_SANDBOX\w*|OPENCODE_SESSION\w*|AGENTLINK_AGENT|TMUX|TMUX_PANE|STY)$/;

/** `leaderGone`: the pid itself exited (and may be reused), so only its group is signalled. */
export function signalGroup(pid: number, signal: NodeJS.Signals | 0, leaderGone = false): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    if (leaderGone) return false;
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false; // already gone
    }
  }
}

/** SIGTERM to a run's process group, SIGKILL to whatever is left after the grace; resolves when done. */
export function endGroup(pid: number, leaderGone: boolean): Promise<void> {
  signalGroup(pid, "SIGTERM", leaderGone);
  const deadline = Date.now() + EXIT_GRACE_MS;
  return new Promise((resolve) => {
    const tick = setInterval(() => {
      const alive = signalGroup(pid, 0, leaderGone);
      if (alive && Date.now() < deadline) return;
      if (alive) signalGroup(pid, "SIGKILL", leaderGone);
      clearInterval(tick);
      resolve();
    }, 50);
  });
}

export interface Live {
  pid: number;
  child: ChildProcess;
  timers: NodeJS.Timeout[];
  stopping?: string;
}

export function runEnv(
  home: string,
  runId: number,
  extra: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !STRIP_ENV.test(k)) env[k] = v;
  return { ...env, ...extra, AGENTLINK_HOME: home, AGENTLINK_RUN: runRef(runId) };
}

/** `claude agents --json` lists sessions open anywhere (interactive and background). */
export function claudeOpen(
  bin: string,
  cwd: string,
  sessionId: string,
  env: Record<string, string>,
): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      bin,
      ["agents", "--json"],
      { cwd, timeout: 10_000, maxBuffer: MAX_LOG, env },
      (error, stdout) => resolve(!error && String(stdout).includes(sessionId)),
    );
  });
}

/**
 * Parses a run's JSONL stdout into an Out (keeping up to MAX_LOG of it in `logPath`) and calls
 * `onEnd` once the CLI and whatever it left in its process group are gone.
 */
export function readOutput(o: {
  child: ChildProcess;
  pid: number;
  runner: Runner;
  logPath: string;
  hasSession: boolean;
  onSession: (sessionId: string) => void;
  onEnd: (out: Out, code: number | null, signal: NodeJS.Signals | null, stderr: string) => void;
}): void {
  const { child, runner, logPath } = o;
  const out: Out = {};
  let buf = "";
  let bytes = 0;
  let stderr = "";
  let sessionSaved = o.hasSession;
  const onLine = (line: string) => {
    if (!line.trim()) return;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    out.started = true;
    runner.parse(obj(event), out);
    if (!sessionSaved && out.sessionId && runner.sessionRe.test(out.sessionId)) {
      sessionSaved = true;
      o.onSession(out.sessionId);
    }
  };
  child.stdout?.on("data", (chunk: Buffer) => {
    if (bytes >= MAX_LOG) return; // the rest is drained, not kept
    const take = chunk.subarray(0, MAX_LOG - bytes);
    bytes += take.length;
    try {
      appendFileSync(logPath, take);
    } catch {
      // the log is a convenience
    }
    buf += take.toString("utf8");
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      onLine(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-2_000);
  });
  let done = false;
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    if (done) return;
    done = true;
    onLine(buf);
    o.onEnd(out, code, signal, stderr);
  };
  child.once("exit", (code, signal) => {
    // Whatever the agent left running in its process group goes too (it may hold the pipes).
    child.once("close", () => finish(code, signal));
    void endGroup(o.pid, true).then(() => setTimeout(() => finish(code, signal), 1_000).unref());
  });
}
