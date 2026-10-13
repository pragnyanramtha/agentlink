import { join } from "node:path";
import type { CanonicalEvent } from "../../runtime.ts";
import { asObj, editBlock, editJson, mergeGroupedHooks, setMcp } from "./edit.ts";
import { dirOf, hookCommand, mcpServer, type Obj, type Planner } from "./shared.ts";

export const gemini: Planner = (ctx, fs, install) => {
  const base = join(dirOf(ctx), ".gemini");
  const h = (event: CanonicalEvent, fast = false) =>
    hookCommand(ctx, { tool: "gemini", event, fast });
  editJson(fs, join(base, "settings.json"), (json) => {
    const hooks = mergeGroupedHooks(
      asObj(json.hooks),
      install
        ? {
            SessionStart: { command: h("session-start") },
            BeforeAgent: { command: h("prompt-submit") },
            AfterTool: { matcher: "*", command: h("post-tool", true) },
            AfterAgent: { command: h("stop") },
            SessionEnd: { command: h("session-end") },
          }
        : null,
    );
    let next: Obj = { ...json, hooks };
    if (Object.keys(hooks).length === 0) delete next.hooks;
    if (ctx.mcp) next = setMcp(next, "mcpServers", install ? mcpServer(ctx) : null);
    return next;
  });
  editBlock(fs, join(base, "GEMINI.md"), install);
  return { steps: [], notes: [] };
};
