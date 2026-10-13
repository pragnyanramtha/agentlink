import { join } from "node:path";
import type { CanonicalEvent } from "../../runtime.ts";
import { type Plan, parseJsonConfig, readText } from "../util.ts";
import { asObj, editBlock, editJson, mergeGroupedHooks, setMcp } from "./edit.ts";
import { claudeDir, dirOf, hookCommand, mcpServer, type Obj, type Planner } from "./shared.ts";

export const claude: Planner = (ctx, fs, install) => {
  const base = ctx.scope === "project" ? join(dirOf(ctx), ".claude") : claudeDir(ctx);
  const h = (event: CanonicalEvent, fast = false) =>
    hookCommand(ctx, { tool: "claude", event, fast });
  editJson(fs, join(base, "settings.json"), (json) => {
    const hooks = mergeGroupedHooks(
      asObj(json.hooks),
      install
        ? {
            SessionStart: { command: h("session-start") },
            UserPromptSubmit: { command: h("prompt-submit") },
            PostToolUse: { matcher: "*", command: h("post-tool", true) },
            Stop: { command: h("stop") },
            Notification: { command: h("notification") },
            SessionEnd: { command: h("session-end") },
          }
        : null,
    );
    const next: Obj = { ...json, hooks };
    if (Object.keys(hooks).length === 0) delete next.hooks;
    return next;
  });
  editBlock(
    fs,
    ctx.scope === "project" ? join(dirOf(ctx), "CLAUDE.md") : join(base, "CLAUDE.md"),
    install,
  );
  const steps: Plan["steps"] = [];
  const notes: string[] = [];
  if (ctx.mcp) {
    if (ctx.scope === "project") {
      editJson(fs, join(dirOf(ctx), ".mcp.json"), (json) =>
        setMcp(json, "mcpServers", install ? mcpServer(ctx) : null),
      );
      if (install)
        notes.push("Claude Code asks once to approve the project MCP server (.mcp.json).");
    } else {
      const global = ctx.env?.CLAUDE_CONFIG_DIR
        ? join(ctx.env.CLAUDE_CONFIG_DIR, ".claude.json")
        : join(ctx.home, ".claude.json");
      const registered = asObj(
        asObj(parseJsonConfig(global, readText(global))).mcpServers,
      ).agentlink;
      if (install && !registered) {
        steps.push({
          cmd: ["claude", "mcp", "add", "-s", "user", "agentlink", "--", ctx.shim, "mcp"],
          why: "register the agentlink MCP server",
        });
      } else if (!install && registered) {
        steps.push({
          cmd: ["claude", "mcp", "remove", "-s", "user", "agentlink"],
          why: "remove the agentlink MCP server",
        });
      }
    }
  }
  return { steps, notes };
};
