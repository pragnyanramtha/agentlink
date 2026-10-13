import { SKILL_MD } from "./skill.ts";
import { agy } from "./targets/agy.ts";
import { claude } from "./targets/claude.ts";
import { codex } from "./targets/codex.ts";
import { copilot } from "./targets/copilot.ts";
import { cursor } from "./targets/cursor.ts";
import { devin } from "./targets/devin.ts";
import { gemini } from "./targets/gemini.ts";
import { opencode } from "./targets/opencode.ts";
import { skillPath } from "./targets/paths.ts";
import {
  dirOf,
  type InstallContext,
  type InstallTool,
  type Planner,
  VirtualFs,
} from "./targets/shared.ts";
import type { Plan } from "./util.ts";

export { planCore } from "./targets/core.ts";
export { onPath, TOOL_BINARIES, windowsInstalls } from "./targets/detect.ts";
export { instructionPath, skillPath } from "./targets/paths.ts";
export {
  hookCommand,
  INSTALL_TOOLS,
  INSTRUCTIONS,
  type InstallContext,
  type InstallTool,
  VirtualFs,
} from "./targets/shared.ts";

/** True if the tool has agentlink wiring (hooks, plugin, MCP) beyond instruction files. */
export function isWired(tool: InstallTool, ctx: InstallContext): boolean {
  const fs = new VirtualFs();
  planTool(tool, { ...ctx, mcp: false }, fs, false);
  return fs.changes().some((ch) => !ch.path.endsWith(".md"));
}

const PLANNERS: Record<InstallTool, Planner> = {
  claude,
  codex,
  opencode,
  cursor,
  devin,
  agy,
  copilot,
  gemini,
};

export function planTool(
  tool: InstallTool,
  ctx: InstallContext,
  fs: VirtualFs,
  install: boolean,
): Omit<Plan, "changes"> {
  if (ctx.scope === "project") fs.root = dirOf(ctx);
  const result = PLANNERS[tool](ctx, fs, install);
  const skill = skillPath(tool, ctx);
  if (skill) {
    const before = fs.read(skill);
    if (install) fs.write(skill, SKILL_MD);
    else if (before !== null) fs.write(skill, null);
  }
  return { tool, ...result };
}
