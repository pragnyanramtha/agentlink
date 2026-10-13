import { join } from "node:path";
import { claudeDir, codexDir, dirOf, type InstallContext, type InstallTool } from "./shared.ts";

/** Where each tool's instruction block lives (several tools can share one file). */
export function instructionPath(tool: InstallTool, ctx: InstallContext): string | undefined {
  const project = ctx.scope === "project";
  const dir = dirOf(ctx);
  switch (tool) {
    case "claude":
      return project ? join(dir, "CLAUDE.md") : join(claudeDir(ctx), "CLAUDE.md");
    case "codex":
      return project ? join(dir, "AGENTS.md") : join(codexDir(ctx), "AGENTS.md");
    case "opencode":
      return project ? join(dir, "AGENTS.md") : join(ctx.home, ".config", "opencode", "AGENTS.md");
    case "cursor":
    case "devin":
      return project ? join(dir, "AGENTS.md") : undefined;
    case "agy":
      return project ? join(dir, "AGENTS.md") : join(ctx.home, ".gemini", "GEMINI.md");
    case "copilot":
      return project
        ? join(dir, "AGENTS.md")
        : join(ctx.home, ".copilot", "copilot-instructions.md");
    case "gemini":
      return join(dir, ".gemini", "GEMINI.md");
  }
}

/** Where each tool loads skills from (the same SKILL.md format everywhere); gemini has none. */
export function skillPath(tool: InstallTool, ctx: InstallContext): string | undefined {
  const project = ctx.scope === "project";
  const dir = dirOf(ctx);
  const at = (base: string) => join(base, "agentlink", "SKILL.md");
  switch (tool) {
    case "claude":
      return at(project ? join(dir, ".claude", "skills") : join(claudeDir(ctx), "skills"));
    case "codex":
      return at(project ? join(dir, ".agents", "skills") : join(codexDir(ctx), "skills"));
    case "opencode":
      return at(
        project
          ? join(dir, ".opencode", "skills")
          : join(ctx.home, ".config", "opencode", "skills"),
      );
    case "devin":
      return at(
        project ? join(dir, ".devin", "skills") : join(ctx.home, ".config", "devin", "skills"),
      );
    case "agy":
      return at(project ? join(dir, ".agents", "skills") : join(ctx.home, ".agents", "skills"));
    case "cursor":
      return at(project ? join(dir, ".cursor", "skills") : join(ctx.home, ".cursor", "skills"));
    case "copilot":
      return at(project ? join(dir, ".github", "skills") : join(ctx.home, ".copilot", "skills"));
    case "gemini":
      return undefined;
  }
}
