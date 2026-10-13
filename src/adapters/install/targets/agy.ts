import { join } from "node:path";
import type { CanonicalEvent } from "../../runtime.ts";
import { editBlock, editJson, setMcp } from "./edit.ts";
import { dirOf, hookCommand, mcpServer, type Planner } from "./shared.ts";

export const agy: Planner = (ctx, fs, install) => {
  const base =
    ctx.scope === "project" ? join(dirOf(ctx), ".agents") : join(ctx.home, ".gemini", "config");
  const h = (event: CanonicalEvent, fast = false) =>
    hookCommand(ctx, { tool: "agy", event, fast, json: true });
  editJson(fs, join(base, "hooks.json"), (json) => {
    const next = { ...json };
    if (install) {
      next.agentlink = {
        enabled: true,
        PreInvocation: [{ type: "command", command: h("pre-model", true), timeout: 10 }],
        Stop: [{ type: "command", command: h("stop"), timeout: 10 }],
      };
    } else delete next.agentlink;
    return next;
  });
  if (ctx.mcp)
    editJson(fs, join(base, "mcp_config.json"), (json) =>
      setMcp(json, "mcpServers", install ? mcpServer(ctx) : null),
    );
  editBlock(
    fs,
    ctx.scope === "project"
      ? join(dirOf(ctx), "AGENTS.md")
      : join(ctx.home, ".gemini", "GEMINI.md"),
    install,
  );
  const notes =
    install && ctx.scope === "project"
      ? ["agy loads workspace hooks only in trusted folders."]
      : [];
  return { steps: [], notes };
};
