import { join } from "node:path";
import type { CanonicalEvent } from "../../runtime.ts";
import { ONE_LINE } from "../skill.ts";
import {
  assertInside,
  type FileChange,
  type JsonObject,
  type Plan,
  readText,
  shq,
} from "../util.ts";

export const INSTALL_TOOLS = [
  "claude",
  "codex",
  "opencode",
  "cursor",
  "devin",
  "agy",
  "copilot",
  "gemini",
] as const;
export type InstallTool = (typeof INSTALL_TOOLS)[number];

export interface InstallContext {
  /** OS home directory (tool configs live under it). */
  home: string;
  /** agentlink home (daemon socket, pending flags, shim). */
  agentlinkHome: string;
  socket: string;
  pendingDir: string;
  shim: string;
  scope: "user" | "project";
  projectDir?: string;
  /** Register the MCP server too (tools like peers/ask/reply as native tools). */
  mcp: boolean;
  env?: NodeJS.ProcessEnv;
}

/** Plans against pending edits, so several tools touching one file compose. */
export class VirtualFs {
  readonly #files = new Map<
    string,
    { before: string | null; after: string | null; mode?: number; symlink?: boolean }
  >();
  /** Project dir: files under it must resolve inside it (set by planTool for project scope). */
  root?: string;

  read(path: string): string | null {
    if (this.root) assertInside(path, this.root);
    const f = this.#files.get(path);
    return f ? f.after : readText(path);
  }

  write(path: string, after: string | null, mode?: number): void {
    if (this.root) assertInside(path, this.root);
    const existing = this.#files.get(path);
    const before = existing ? existing.before : readText(path);
    this.#files.set(path, { before, after, ...(mode !== undefined ? { mode } : {}) });
  }

  symlink(path: string, target: string | null, current: string | null): void {
    this.#files.set(path, { before: current, after: target, symlink: true });
  }

  /** Drops a planned change (the file stays as it is). */
  revert(path: string): void {
    this.#files.delete(path);
  }

  changes(): FileChange[] {
    return [...this.#files.entries()]
      .filter(([, f]) => f.symlink || f.before !== f.after)
      .map(([path, f]) => ({
        path,
        before: f.before,
        after: f.after,
        ...(f.mode !== undefined ? { mode: f.mode } : {}),
        ...(f.symlink ? { symlink: true } : {}),
      }));
  }
}

/** The block agentlink adds to instruction files: one line; the details are in the skill. */
export const INSTRUCTIONS = ONE_LINE;

// ------------------------------------------------------------------ hook commands

interface HookCmd {
  tool: string;
  event: CanonicalEvent;
  /** Skip Node entirely unless mail is pending or the process is new (per-tool-call hooks). */
  fast?: boolean;
  /** The CLI expects a JSON object on stdout. */
  json?: boolean;
}

export function hookCommand(ctx: InstallContext, h: HookCmd): string {
  const shim = shq(ctx.shim);
  const bail = h.json ? "{ echo '{}'; exit 0; }" : "exit 0";
  // Run Node only if mail is pending, the agent is idle (so it gets marked busy), or unknown.
  const fast = h.fast
    ? `D=${shq(ctx.pendingDir)}; [ -e "$D/pid-$PPID" ] || [ -e "$D/idle-$PPID" ] || [ ! -e "$D/known-$PPID" ] || ${bail}; `
    : "";
  return `${fast}[ -x ${shim} ] || ${bail}; exec ${shim} hook ${h.tool} ${h.event}`;
}

// ------------------------------------------------------------------ per-tool plans

export type Obj = JsonObject;

export type Planner = (
  ctx: InstallContext,
  fs: VirtualFs,
  install: boolean,
) => Omit<Plan, "tool" | "changes">;

export const dirOf = (ctx: InstallContext) =>
  ctx.scope === "project" ? (ctx.projectDir as string) : ctx.home;
export const mcpServer = (ctx: InstallContext): Obj => ({ command: ctx.shim, args: ["mcp"] });
// User-level config dirs, moved by the tools' own env vars.
export const claudeDir = (ctx: InstallContext) =>
  ctx.env?.CLAUDE_CONFIG_DIR || join(ctx.home, ".claude");
export const codexDir = (ctx: InstallContext) => ctx.env?.CODEX_HOME || join(ctx.home, ".codex");
