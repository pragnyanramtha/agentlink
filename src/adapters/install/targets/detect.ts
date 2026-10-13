import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { isWsl, onWindowsDrive } from "../../../core/wsl.ts";
import type { InstallTool } from "./shared.ts";

export const TOOL_BINARIES: Record<InstallTool, string[]> = {
  claude: ["claude"],
  codex: ["codex"],
  opencode: ["opencode"],
  cursor: ["cursor-agent", "agent"],
  devin: ["devin"],
  agy: ["agy"],
  copilot: ["copilot"],
  gemini: ["gemini"],
};

/** First of `names` on PATH. Under WSL, Windows drives don't count: agents there run on Windows. */
export function onPath(
  names: string[],
  env: NodeJS.ProcessEnv = process.env,
  wsl = isWsl(),
): string | undefined {
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (wsl && onWindowsDrive(dir)) continue;
    for (const name of names) {
      if (dir && existsSync(join(dir, name))) return join(dir, name);
    }
  }
  return undefined;
}

/** Windows installs of `names` on PATH (WSL appends Windows' PATH): `claude`, `claude.exe`, … */
export function windowsInstalls(names: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const found = (env.PATH ?? "")
    .split(delimiter)
    .filter(onWindowsDrive)
    .flatMap((dir) => names.flatMap((n) => [join(dir, n), join(dir, `${n}.exe`)]))
    .filter((p) => existsSync(p));
  return [...new Set(found)];
}
