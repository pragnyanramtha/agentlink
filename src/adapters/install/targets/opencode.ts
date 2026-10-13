import { join } from "node:path";
import { openCodePluginSource } from "../opencode-plugin.ts";
import { editBlock, editJson, setMcp } from "./edit.ts";
import { dirOf, type Planner } from "./shared.ts";

export const opencode: Planner = (ctx, fs, install) => {
  const base =
    ctx.scope === "project" ? join(dirOf(ctx), ".opencode") : join(ctx.home, ".config", "opencode");
  fs.write(join(base, "plugin", "agentlink.ts"), install ? openCodePluginSource(ctx.socket) : null);
  if (ctx.mcp) {
    const cfg =
      ctx.scope === "project" ? join(dirOf(ctx), "opencode.json") : join(base, "opencode.json");
    editJson(fs, cfg, (json) =>
      setMcp(
        json,
        "mcp",
        install ? { type: "local", command: [ctx.shim, "mcp"], enabled: true } : null,
      ),
    );
  }
  editBlock(
    fs,
    ctx.scope === "project" ? join(dirOf(ctx), "AGENTS.md") : join(base, "AGENTS.md"),
    install,
  );
  return { steps: [], notes: [] };
};
