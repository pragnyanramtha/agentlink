import { join } from "node:path";
import type { CanonicalEvent } from "../../runtime.ts";
import { asObj, editBlock, editJson, mergeFlatHooks, setMcp } from "./edit.ts";
import { dirOf, hookCommand, mcpServer, type Planner } from "./shared.ts";

export const cursor: Planner = (ctx, fs, install) => {
  const base = join(dirOf(ctx), ".cursor");
  const h = (event: CanonicalEvent, fast = false) =>
    hookCommand(ctx, { tool: "cursor", event, fast, json: true });
  editJson(fs, join(base, "hooks.json"), (json) => {
    const hooks = mergeFlatHooks(
      asObj(json.hooks),
      install
        ? {
            sessionStart: h("session-start"),
            postToolUse: h("post-tool", true),
            stop: h("stop"),
            sessionEnd: h("session-end"),
          }
        : null,
      (command) => ({ command, timeout: 10 }),
    );
    const onlyOurs = Object.keys(json).every((k) => k === "version" || k === "hooks");
    if (!install && Object.keys(hooks).length === 0 && onlyOurs) return null;
    return { version: json.version ?? 1, ...json, hooks };
  });
  if (ctx.mcp)
    editJson(fs, join(base, "mcp.json"), (json) =>
      setMcp(json, "mcpServers", install ? mcpServer(ctx) : null),
    );
  if (ctx.scope === "project") editBlock(fs, join(dirOf(ctx), "AGENTS.md"), install);
  return { steps: [], notes: [] };
};
