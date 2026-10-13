import { join } from "node:path";
import type { CanonicalEvent } from "../../runtime.ts";
import type { Plan } from "../util.ts";
import { asObj, editBlock, editJson, mergeGroupedHooks } from "./edit.ts";
import { codexDir, dirOf, hookCommand, type Obj, type Planner } from "./shared.ts";

export const codex: Planner = (ctx, fs, install) => {
  const base = ctx.scope === "project" ? join(dirOf(ctx), ".codex") : codexDir(ctx);
  const h = (event: CanonicalEvent, fast = false) =>
    hookCommand(ctx, { tool: "codex", event, fast });
  editJson(fs, join(base, "hooks.json"), (json) => {
    const hooks = mergeGroupedHooks(
      asObj(json.hooks),
      install
        ? {
            SessionStart: { command: h("session-start") },
            UserPromptSubmit: { command: h("prompt-submit") },
            PostToolUse: { command: h("post-tool", true) },
            Stop: { command: h("stop") },
          }
        : null,
    );
    const next: Obj = { ...json, hooks };
    if (Object.keys(hooks).length === 0 && Object.keys(json).length <= 1) return null;
    return next;
  });
  editBlock(
    fs,
    ctx.scope === "project" ? join(dirOf(ctx), "AGENTS.md") : join(base, "AGENTS.md"),
    install,
  );
  const notes: string[] = [];
  const steps: Plan["steps"] = [];
  if (ctx.scope === "user") {
    // `notify` is user-level only; agentlink uses it to learn that a turn finished.
    const tomlPath = join(base, "config.toml");
    const toml = fs.read(tomlPath);
    const marker = "# agentlink: turn-complete notifications";
    const ours = `notify = [${[ctx.shim, "hook", "codex", "turn-complete"].map((s) => JSON.stringify(s)).join(", ")}] ${marker}`;
    const lines = (toml ?? "").split("\n");
    const idx = lines.findIndex((l) => l.includes(marker));
    if (install) {
      const foreign = lines.findIndex((l) => /^\s*notify\s*=/.test(l) && !l.includes(marker));
      if (foreign >= 0) {
        notes.push(
          "Codex already has a `notify` program; agentlink relies on its Stop hook instead.",
        );
      } else if (idx < 0) {
        const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
        const at = firstTable < 0 ? lines.length : firstTable;
        lines.splice(at, 0, ours, ...(firstTable < 0 ? [] : [""]));
        fs.write(tomlPath, lines.join("\n"));
      } else if (lines[idx] !== ours) {
        lines[idx] = ours;
        fs.write(tomlPath, lines.join("\n"));
      }
    } else if (idx >= 0) {
      lines.splice(idx, lines[idx + 1] === "" ? 2 : 1);
      fs.write(tomlPath, lines.join("\n"));
    }
    if (ctx.mcp) {
      const has = /^\s*\[mcp_servers\.agentlink\]/m.test(toml ?? "");
      if (install && !has)
        steps.push({
          cmd: ["codex", "mcp", "add", "agentlink", "--", ctx.shim, "mcp"],
          why: "register the agentlink MCP server",
        });
      if (!install && has)
        steps.push({
          cmd: ["codex", "mcp", "remove", "agentlink"],
          why: "remove the agentlink MCP server",
        });
    }
  }
  if (install)
    notes.push("Codex runs new hooks only after you trust them: open Codex and run /hooks once.");
  return { steps, notes };
};
