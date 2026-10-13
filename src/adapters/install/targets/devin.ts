import { join } from "node:path";
import type { CanonicalEvent } from "../../runtime.ts";
import { asObj, editBlock, editJson, mergeGroupedHooks, setMcp } from "./edit.ts";
import { dirOf, hookCommand, mcpServer, type Obj, type Planner } from "./shared.ts";

export const devin: Planner = (ctx, fs, install) => {
  const h = (event: CanonicalEvent, fast = false) =>
    hookCommand(ctx, { tool: "devin", event, fast });
  const wanted = install
    ? {
        SessionStart: { command: h("session-start") },
        UserPromptSubmit: { command: h("prompt-submit") },
        PostToolUse: { matcher: "", command: h("post-tool", true) },
        Stop: { command: h("stop") },
        SessionEnd: { command: h("session-end") },
      }
    : null;
  const notes: string[] = [];
  if (ctx.scope === "project") {
    editJson(fs, join(dirOf(ctx), ".devin", "hooks.v1.json"), (json) => {
      const merged = mergeGroupedHooks(json, wanted);
      return Object.keys(merged).length ? merged : null;
    });
    if (ctx.mcp)
      editJson(fs, join(dirOf(ctx), ".devin", "mcp_config.json"), (json) =>
        setMcp(json, "mcpServers", install ? mcpServer(ctx) : null),
      );
    editBlock(fs, join(dirOf(ctx), "AGENTS.md"), install);
  } else {
    const base = join(ctx.home, ".config", "devin");
    editJson(fs, join(base, "config.json"), (json) => {
      const hooks = mergeGroupedHooks(asObj(json.hooks), wanted);
      const next: Obj = { ...json, hooks };
      if (Object.keys(hooks).length === 0) delete next.hooks;
      return next;
    });
    if (ctx.mcp)
      editJson(fs, join(base, "mcp_config.json"), (json) =>
        setMcp(json, "mcpServers", install ? mcpServer(ctx) : null),
      );
    if (install)
      notes.push(
        "Devin CLI also runs Claude Code hooks; agentlink detects Devin and ignores the duplicate.",
      );
  }
  return { steps: [], notes };
};
