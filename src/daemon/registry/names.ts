import { basename } from "node:path";
import { NAME_RE, slugify } from "../../core/addr.ts";
import { AgentLinkError, invalid } from "../../core/errors.ts";
import { modelFamily } from "../../core/identity.ts";
import { ulid } from "../../core/ids.ts";
import { type DaemonContext, iso } from "../context.ts";
import type { AgentRow } from "../types.ts";
import { isLive } from "./view.ts";

const DEFAULT_BRANCHES = ["main", "master", "HEAD", "trunk", "develop"];
/** Auto names stay addressable (NAME_RE allows 63 characters) even with a number appended. */
const clipName = (name: string) => slugify(name, 56);

export interface NameLookup {
  byId(id: string): AgentRow | undefined;
  byName(name: string): AgentRow | undefined;
}

/** Agent names: automatic ones, names people choose, renames and the aliases they leave. */
export class Names {
  readonly #ctx: DaemonContext;
  readonly #agents: NameLookup;

  constructor(ctx: DaemonContext, agents: NameLookup) {
    this.#ctx = ctx;
    this.#agents = agents;
  }

  /** A free name for a spawned agent: `<tool>-<folder>`, numbered when taken (never a takeover). */
  freeName(tool: string, cwd: string): string {
    const base = clipName(`${slugify(tool, 16)}-${slugify(basename(cwd) || "agent", 40)}`);
    for (const name of [base, ...Array.from({ length: 98 }, (_, i) => `${base}-${i + 2}`)]) {
      if (!this.resolveName(name)) return name;
    }
    return `${base}-${ulid().slice(-6).toLowerCase()}`;
  }

  /**
   * Names say what and where: `<tool>-<project>` (`codex-api`), never the bare tool name, which
   * stops meaning anything once a second session starts. Another live session in the same
   * project adds its branch (`codex-api-feat-login`), then its model family when that tells them
   * apart (`claude-api-sonnet`), then a number. A new session in the same place (git repo, else
   * working directory) takes over an offline agent's name with the mail waiting for it; a
   * session elsewhere never does, so one project's messages never reach another's.
   */
  autoName(
    tool: string,
    project: string,
    branch: string | undefined,
    place: string | undefined,
    model: string | undefined,
    freeOnly: boolean,
  ): { name: string; takeover?: AgentRow } {
    const base = clipName(`${slugify(tool, 16)}-${slugify(project, 40)}`);
    const byBranch =
      branch && !DEFAULT_BRANCHES.includes(branch)
        ? clipName(`${base}-${slugify(branch, 24)}`)
        : undefined;
    const last = byBranch ?? base;
    const family = model ? modelFamily(model) : undefined;
    const holder = this.#agents.byName(last);
    const qualified =
      family && holder && (holder.model ? modelFamily(holder.model) : undefined) !== family
        ? clipName(`${last}-${slugify(family, 16)}`)
        : undefined;
    const numbered = Array.from({ length: 98 }, (_, i) => `${clipName(last)}-${i + 2}`);
    for (const name of [base, byBranch, qualified, ...numbered]) {
      if (!name) continue;
      const row = this.#agents.byName(name);
      if (!row) return { name };
      if (!freeOnly && this.inheritable(row, tool, place)) return { name, takeover: row };
    }
    return { name: `${clipName(base)}-${ulid().slice(-6).toLowerCase()}` };
  }

  /**
   * An offline agent's name (and queued mail) passes only to a session in the same place.
   * Folder names are not unique (~/work/api, ~/oss/api), and an unknown place never matches.
   */
  inheritable(row: AgentRow, tool: string, place: string | undefined): boolean {
    return (
      !isLive(row) &&
      row.tool === tool &&
      row.name_source === "auto" &&
      !!place &&
      (row.repo_root ?? row.cwd ?? undefined) === place
    );
  }

  /** Named by an earlier version: just the tool (`codex`). */
  legacy(row: AgentRow): boolean {
    return row.name_source === "auto" && row.name === slugify(row.tool, 16);
  }

  /** A new automatic name; the old one stays an alias, so addresses people copied still work. */
  renameAuto(row: AgentRow, name: string): void {
    const { store } = this.#ctx;
    store.run("UPDATE agents SET name = ? WHERE id = ?", name, row.id);
    store.run("DELETE FROM agent_aliases WHERE name = ?", name);
    store.run(
      "INSERT OR REPLACE INTO agent_aliases (name, agent_id, created_at) VALUES (?, ?, ?)",
      row.name,
      row.id,
      iso(this.#ctx.now()),
    );
  }

  claimUserName(raw: string): { name: string; takeover?: AgentRow } {
    const name = raw.trim().toLowerCase();
    if (!NAME_RE.test(name)) throw invalid(`invalid agent name "${raw}"`);
    const row = this.#agents.byName(name);
    if (!row) return { name };
    if (isLive(row)) {
      throw new AgentLinkError("name_taken", `name "${name}" is used by a running agent`, 409);
    }
    return { name, takeover: row };
  }

  /** Renames an agent. Taking a name held by an offline agent inherits its queued mail. */
  rename(agentId: string, raw: string): void {
    const name = raw.trim().toLowerCase();
    if (!NAME_RE.test(name)) throw invalid(`invalid agent name "${raw}"`);
    const { store } = this.#ctx;
    store.tx(() => {
      const holder = this.#agents.byName(name);
      if (holder && holder.id !== agentId) {
        if (isLive(holder)) {
          throw new AgentLinkError("name_taken", `name "${name}" is used by a running agent`, 409);
        }
        store.run(
          "UPDATE deliveries SET to_agent_id = ?, to_addr = ? WHERE to_agent_id = ? AND state IN ('queued','delivered','held')",
          agentId,
          name,
          holder.id,
        );
        store.run(
          "UPDATE agents SET name = ? WHERE id = ?",
          `${name}-prev-${holder.id.slice(-4).toLowerCase()}`,
          holder.id,
        );
      }
      const before = this.#agents.byId(agentId);
      store.run("UPDATE agents SET name = ?, name_source = 'user' WHERE id = ?", name, agentId);
      store.run("DELETE FROM agent_aliases WHERE name = ?", name);
      if (before && before.name !== name) {
        store.run(
          "INSERT OR REPLACE INTO agent_aliases (name, agent_id, created_at) VALUES (?, ?, ?)",
          before.name,
          agentId,
          new Date().toISOString(),
        );
      }
    });
  }

  /** An agent by its current name, or by a name it had before a rename. */
  resolveName(name: string): { agent: AgentRow; renamedFrom?: string } | undefined {
    const current = this.#agents.byName(name);
    if (current) return { agent: current };
    const alias = this.#ctx.store.get<{ agent_id: string }>(
      "SELECT agent_id FROM agent_aliases WHERE name = ?",
      name.trim().toLowerCase(),
    );
    const agent = alias ? this.#agents.byId(alias.agent_id) : undefined;
    return agent ? { agent, renamedFrom: name } : undefined;
  }

  /** Names an agent had before renames (newest first). */
  aliasesOf(agentId: string): string[] {
    return this.#ctx.store
      .all<{ name: string }>(
        "SELECT name FROM agent_aliases WHERE agent_id = ? ORDER BY created_at DESC LIMIT 5",
        agentId,
      )
      .map((r) => r.name);
  }
}
