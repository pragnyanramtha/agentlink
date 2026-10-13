import { existsSync, readlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { isSymlinkTo, shq } from "../util.ts";
import type { InstallContext, VirtualFs } from "./shared.ts";

function linkTarget(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

/** The launcher every hook and MCP config points at, plus a PATH link so agents can run `agentlink`. */
export function planCore(
  ctx: InstallContext,
  fs: VirtualFs,
  install: boolean,
  launcher: { node: string; entry: string },
): string[] {
  const notes: string[] = [];
  // Hooks run with the agent's environment; pin the home this launcher was installed for.
  const body = `#!/bin/sh\n# agentlink launcher (written by \`agentlink install\`)\n: "\${AGENTLINK_HOME:=${ctx.agentlinkHome.replace(/(["\\$`])/g, "\\$1")}}"\nexport AGENTLINK_HOME\nexec ${shq(launcher.node)} ${shq(launcher.entry)} "$@"\n`;
  fs.write(ctx.shim, install ? body : null, 0o755);
  const localBin = join(ctx.home, ".local", "bin");
  const link = join(localBin, "agentlink");
  const path = ctx.env?.PATH ?? process.env.PATH ?? "";
  const onPathDir = path.split(delimiter).includes(localBin);
  if (install) {
    if (!onPathDir) {
      notes.push(`Add ${join(ctx.agentlinkHome, "bin")} to PATH so agents can run \`agentlink\`.`);
    } else if (existsSync(link) && !isSymlinkTo(link, ctx.shim)) {
      const target = linkTarget(link);
      notes.push(
        target?.endsWith("/bin/agentlink")
          ? `agentlink is already on PATH (${link} → ${target}); leaving it.`
          : `${link} exists and is not agentlink's; leaving it alone.`,
      );
    } else if (!isSymlinkTo(link, ctx.shim)) {
      fs.symlink(link, ctx.shim, null);
    }
  } else if (isSymlinkTo(link, ctx.shim)) {
    fs.symlink(link, null, ctx.shim);
  }
  return notes;
}
