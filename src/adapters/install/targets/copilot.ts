import { join } from "node:path";
import type { CanonicalEvent } from "../../runtime.ts";
import { toJson } from "../util.ts";
import { editBlock, editJson, setMcp } from "./edit.ts";
import { dirOf, hookCommand, type Planner } from "./shared.ts";

export const copilot: Planner = (ctx, fs, install) => {
  const h = (event: CanonicalEvent, fast = false) =>
    hookCommand(ctx, { tool: "copilot", event, fast, json: true });
  const file =
    ctx.scope === "project"
      ? join(dirOf(ctx), ".github", "hooks", "agentlink.json")
      : join(ctx.home, ".copilot", "hooks", "agentlink.json");
  const entry = (bash: string) => ({ type: "command", bash, timeoutSec: 10 });
  fs.write(
    file,
    install
      ? toJson({
          version: 1,
          hooks: {
            sessionStart: [entry(h("session-start"))],
            userPromptSubmitted: [entry(h("prompt-submit"))],
            postToolUse: [entry(h("post-tool", true))],
            agentStop: [entry(h("stop"))],
            notification: [entry(h("notification"))],
            sessionEnd: [entry(h("session-end"))],
          },
        })
      : null,
  );
  if (ctx.mcp && ctx.scope === "user") {
    editJson(fs, join(ctx.home, ".copilot", "mcp-config.json"), (json) =>
      setMcp(
        json,
        "mcpServers",
        install ? { type: "local", command: ctx.shim, args: ["mcp"], tools: ["*"] } : null,
      ),
    );
  }
  editBlock(
    fs,
    ctx.scope === "project"
      ? join(dirOf(ctx), "AGENTS.md")
      : join(ctx.home, ".copilot", "copilot-instructions.md"),
    install,
  );
  return { steps: [], notes: [] };
};
