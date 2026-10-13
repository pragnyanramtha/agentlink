import { parseAddress } from "../../core/addr.ts";
import { AgentLinkError, invalid, notFound } from "../../core/errors.ts";
import { coversQuery, facetsOf, homeShort, identityLine } from "../../core/identity.ts";
import { didYouMean } from "../../core/suggest.ts";
import type { DaemonContext } from "../context.ts";
import type { Mailbox } from "../mailbox.ts";
import type { Registry } from "../registry.ts";
import { type AgentRow, type MessageRow, type Sender, toolLabel } from "../types.ts";
import type { Recipient, RemoteInfo } from "./types.ts";

/** Turns addresses as people and agents type them into local, human and teammate recipients. */
export class Recipients {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly #box: Mailbox;

  constructor(ctx: DaemonContext, registry: Registry, box: Mailbox) {
    this.#ctx = ctx;
    this.#registry = registry;
    this.#box = box;
  }

  /**
   * Addresses copied from peers may carry a session tag: "claude #7f3a", "alice/codex#c01d", or
   * be just "#7f3a". The tag picks among the agents the rest matches; an exact name wins anyway.
   */
  #fromTag(input: string): { addr: string; tag?: string } {
    const m = /^\s*(\S*?)\s*#([a-z0-9]{1,8})\s*$/i.exec(input);
    if (!m) return { addr: input };
    const [, name, raw] = m as unknown as [string, string, string];
    const tag = raw.toLowerCase();
    if (name) return { addr: name, tag };
    const local = this.#registry
      .list({ includeOffline: true })
      .filter((a) => this.#registry.tagOf(a) === tag);
    const remote = (this.#box.remote?.handles() ?? []).flatMap((h) =>
      (this.#box.remote?.agentInfos(h) ?? [])
        .filter((a) => a.sid === tag)
        .map((a) => `${h}/${a.name}`),
    );
    const all = [...local.map((a) => a.name), ...remote];
    if (all.length === 1) return { addr: all[0] as string };
    if (all.length > 1)
      throw invalid(`#${tag} matches several agents; use one of: ${all.join(", ")}`);
    throw new AgentLinkError(
      "not_found",
      `no agent with session tag #${tag}; see: agentlink peers`,
      404,
    );
  }

  /** One running match (else one offline match), or a clear error listing who matches. */
  #pick<T extends { state?: string }>(
    query: string,
    found: T[],
    describe: (a: T) => string,
  ): T | undefined {
    const live = found.filter((a) => a.state === "busy" || a.state === "idle");
    const pool = live.length ? live : found;
    if (pool.length > 1) {
      throw invalid(
        `"${query}" matches ${pool.length} agents; use a full name: ${pool.slice(0, 8).map(describe).join("; ")}`,
      );
    }
    return pool[0];
  }

  #describeLocal(a: AgentRow): string {
    return identityLine({
      name: a.name,
      harness: toolLabel(a.tool),
      model: a.model,
      dir: a.cwd ? homeShort(a.cwd) : a.project,
      branch: a.branch,
    });
  }

  /** A teammate's agent by facets of its presence (model, project, …); title words last. */
  #remoteByFacets(member: string, query: string, tag?: string): string | undefined {
    const infos = (this.#box.remote?.agentInfos(member) ?? []).filter((a) => !tag || a.sid === tag);
    const describe = (a: RemoteInfo) =>
      identityLine({
        name: `${member}/${a.name}`,
        harness: toolLabel(a.tool),
        model: a.model ?? null,
        dir: a.project ?? null,
        branch: a.branch ?? null,
        host: a.host ?? null,
      });
    for (const withTitle of [false, true]) {
      const found = infos.filter((a) => coversQuery(query, facetsOf(a, { withTitle })));
      if (found.length) return this.#pick(`${member}/${query}`, found, describe)?.name;
    }
    return undefined;
  }

  #noSuchAgent(name: string): AgentLinkError {
    const known = [
      ...this.#registry.list({ includeOffline: true }).map((a) => a.name),
      ...(this.#box.remote?.handles() ?? []).flatMap((h) =>
        (this.#box.remote?.agentsOf(h) ?? []).map((a) => `${h}/${a}`),
      ),
    ];
    return new AgentLinkError(
      "not_found",
      `no agent named "${name}"${didYouMean(name, known)}; see: agentlink peers`,
      404,
    );
  }

  resolve(sender: Sender, to: string[], original?: MessageRow): Recipient[] {
    const handle = this.#box.handle;
    const out: Recipient[] = [];
    const humanRecipient = (): Recipient => ({
      addr: { member: handle, role: "human" },
      toAddr: `@${handle}`,
      human: true,
    });
    const agentRecipient = (agent: AgentRow): Recipient => ({
      addr: { member: handle, agent: agent.name, role: "agent" },
      toAddr: agent.name,
      agent,
    });
    const remoteRecipient = (member: string, agent?: string, tag?: string): Recipient => {
      const remote = this.#box.remote;
      if (!remote) throw teamNotReady(agent ? `${member}/${agent}` : `@${member}`);
      if (!remote.handles().includes(member)) {
        throw new AgentLinkError(
          "not_found",
          `no team member "${member}"${didYouMean(member, remote.handles())}; see: agentlink team`,
          404,
        );
      }
      // Presence lists a teammate's agents; catch typos before anything waits on them.
      // Exact names and aliases first, then facets of what they say they are ("alice/opus").
      const theirs = remote.agentsOf(member);
      if (agent && !theirs.includes(agent)) {
        const renamed = remote.aliasesOf(member, agent) ?? this.#remoteByFacets(member, agent, tag);
        if (renamed) agent = renamed;
      }
      if (agent && theirs.length > 0 && !theirs.includes(agent)) {
        throw new AgentLinkError(
          "not_found",
          `${member} has no agent named "${agent}"${didYouMean(agent, theirs)}; ${member}'s agents: ${theirs.join(", ")}`,
          404,
        );
      }
      return {
        addr: agent
          ? { member, agent, team: remote.teamName, role: "agent" }
          : { member, team: remote.teamName, role: "human" },
        toAddr: agent ? `${member}/${agent}` : `@${member}`,
        remote: member,
      };
    };

    if (to.length === 0) {
      if (!original) throw invalid("no recipient given");
      const author = original.from_agent_id
        ? this.#registry.byId(original.from_agent_id)
        : undefined;
      const origin = this.#box.envelopeOf(original).from;
      if (author) out.push(agentRecipient(author));
      else if (original.from_addr === `@${handle}`) out.push(humanRecipient());
      else if (origin.member !== handle && origin.role !== "system") {
        out.push(
          remoteRecipient(origin.member, origin.role === "agent" ? origin.agent : undefined),
        );
      } else throw invalid(`cannot route a reply to ${original.from_addr}`);
    }

    // A local agent by exact name or alias, else by facets ("opus", "codex-api"); title words
    // count only after teammates' exact names, so a session title can't take someone's address.
    const localAgent = (name: string, tag?: string, beforeTitles?: () => boolean) => {
      const found = this.#registry.resolveName(name)?.agent;
      if (found) return found;
      for (const withTitle of [false, true]) {
        if (withTitle && beforeTitles?.()) return undefined;
        const facets = this.#registry.byFacets(name, { withTitle, ...(tag ? { tag } : {}) });
        const one = this.#pick(name, facets, (a) => this.#describeLocal(a));
        if (one) return one;
      }
      return undefined;
    };

    for (const input of to) {
      const { addr: raw, tag } = this.#fromTag(input);
      const spec = parseAddress(raw);
      switch (spec.kind) {
        case "name": {
          if (spec.name === handle && !this.#registry.resolveName(spec.name)) {
            out.push(humanRecipient());
            break;
          }
          // A bare name can also mean a teammate's agent (exact name only), when unambiguous.
          let owners: string[] = [];
          const found = localAgent(spec.name, tag, () => {
            owners = (this.#box.remote?.handles() ?? []).filter((h) =>
              this.#box.remote?.agentsOf(h).includes(spec.name),
            );
            return owners.length > 0;
          });
          if (found) out.push(agentRecipient(this.#registry.refreshLiveness(found)));
          else if (owners.length === 1) out.push(remoteRecipient(owners[0] as string, spec.name));
          else if (owners.length > 1) {
            throw invalid(
              `"${spec.name}" is ambiguous; use one of: ${owners.map((h) => `${h}/${spec.name}`).join(", ")}`,
            );
          } else throw this.#noSuchAgent(spec.name);
          break;
        }
        case "member":
          if (spec.member === handle) out.push(humanRecipient());
          else out.push(remoteRecipient(spec.member));
          break;
        case "member-agent": {
          if (spec.member !== handle) {
            out.push(remoteRecipient(spec.member, spec.agent, tag));
            break;
          }
          const found = localAgent(spec.agent, tag);
          if (!found) throw this.#noSuchAgent(spec.agent);
          out.push(agentRecipient(this.#registry.refreshLiveness(found)));
          break;
        }
        case "repo": {
          const agents = this.#ctx.store
            .all<AgentRow>(
              "SELECT * FROM agents WHERE (repo_remote = ? OR repo_root = ?) AND state IN ('busy','idle')",
              spec.repo,
              spec.repo,
            )
            .filter((a) => sender.kind !== "agent" || a.id !== sender.agent.id);
          if (agents.length === 0) throw notFound(`running agents in repo ${spec.repo}`);
          out.push(...agents.map(agentRecipient));
          break;
        }
        case "a2a":
          throw new AgentLinkError("not_supported", "A2A agents are not supported yet", 501);
      }
    }

    const unique = new Map<string, Recipient>();
    for (const r of out) unique.set(r.toAddr, r);
    if (sender.kind === "agent" && unique.has(sender.agent.name)) {
      throw invalid("an agent cannot message itself");
    }
    return [...unique.values()];
  }

  resolvable(sender: Sender, address: string): boolean {
    try {
      this.resolve(sender, [address]);
      return true;
    } catch {
      return false;
    }
  }
}

function teamNotReady(addr: string): AgentLinkError {
  return new AgentLinkError(
    "no_team",
    `"${addr}" is a team address; join a team first (agentlink team join <invite>)`,
    400,
  );
}
