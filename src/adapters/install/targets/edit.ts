import { isAgentlinkCommand, parseJsonConfig, removeBlock, toJson, upsertBlock } from "../util.ts";
import { INSTRUCTIONS, type Obj, type VirtualFs } from "./shared.ts";

// Missing values start empty; a value of another shape is left for the user to fix, never replaced.
export const asObj = (v: unknown, what = "hooks"): Obj => {
  if (v === undefined || v === null) return {};
  if (typeof v === "object" && !Array.isArray(v)) return v as Obj;
  throw new Error(
    `"${what}" in this config is not an object; fix it by hand, then run install again`,
  );
};
export const asArr = (v: unknown, what = "hooks"): unknown[] => {
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) return v;
  throw new Error(`"${what}" in this config is not a list; fix it by hand, then run install again`);
};

/** Claude-style `{ Event: [{ matcher?, hooks: [{ type, command, timeout }] }] }`: drop ours, add ours. */
export function mergeGroupedHooks(
  hooks: Obj,
  wanted: Record<string, { command: string; matcher?: string }> | null,
): Obj {
  const out: Obj = {};
  for (const [event, groups] of Object.entries(hooks)) {
    const kept = asArr(groups)
      .map((g) => {
        const group = asObj(g);
        const inner = asArr(group.hooks).filter((h) => !isAgentlinkCommand(asObj(h).command));
        return { ...group, hooks: inner };
      })
      .filter((g) => asArr(g.hooks).length > 0);
    if (kept.length) out[event] = kept;
  }
  for (const [event, spec] of Object.entries(wanted ?? {})) {
    const group: Obj = {
      ...(spec.matcher !== undefined ? { matcher: spec.matcher } : {}),
      hooks: [{ type: "command", command: spec.command, timeout: 10 }],
    };
    out[event] = [...asArr(out[event]), group];
  }
  return out;
}

/** Cursor/Copilot flat `{ event: [{ command|bash, … }] }`. */
export function mergeFlatHooks(
  hooks: Obj,
  wanted: Record<string, string> | null,
  entry: (command: string) => Obj,
): Obj {
  const out: Obj = {};
  for (const [event, list] of Object.entries(hooks)) {
    const kept = asArr(list).filter((h) => {
      const o = asObj(h);
      return !isAgentlinkCommand(o.command) && !isAgentlinkCommand(o.bash);
    });
    if (kept.length) out[event] = kept;
  }
  for (const [event, command] of Object.entries(wanted ?? {}))
    out[event] = [...asArr(out[event]), entry(command)];
  return out;
}

export function editJson(fs: VirtualFs, path: string, edit: (json: Obj) => Obj | null): void {
  const before = fs.read(path);
  const json = parseJsonConfig(path, before);
  const after = edit(json);
  // A config that ends up empty ({}) after removing agentlink is removed as well.
  if (after === null || Object.keys(after).length === 0) {
    if (before !== null) fs.write(path, null);
    return;
  }
  const text = toJson(after);
  if (before !== null && JSON.stringify(parseJsonConfig(path, before)) === JSON.stringify(after))
    return;
  fs.write(path, text);
}

export function setMcp(json: Obj, key: string, server: Obj | null): Obj {
  const servers = { ...asObj(json[key]) };
  if (server) servers.agentlink = server;
  else delete servers.agentlink;
  const next = { ...json, [key]: servers };
  if (Object.keys(servers).length === 0) delete next[key];
  return next;
}

export function editBlock(fs: VirtualFs, path: string, install: boolean): void {
  const before = fs.read(path);
  if (install) {
    fs.write(path, upsertBlock(before, INSTRUCTIONS));
    return;
  }
  if (before === null) return;
  const after = removeBlock(before);
  fs.write(path, after === "" ? null : after);
}
