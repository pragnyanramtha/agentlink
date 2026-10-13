import { hostname } from "node:os";
import { slugify } from "../core/addr.ts";
import { defaultRelay } from "../core/config.ts";
import { fingerprint } from "../core/crypto.ts";
import { invalid } from "../core/errors.ts";
import { codeId, newInviteCode, sealInvite } from "../core/invite-code.ts";
import { safeField } from "../core/sanitize.ts";
import { encodeInvite } from "../relay/protocol.ts";
import type { DaemonContext } from "./context.ts";
import type { DeliveryEngine } from "./delivery.ts";
import { type Mailbox, remoteHandleOf } from "./mailbox.ts";
import type { Registry } from "./registry.ts";
import { RelayClient } from "./relay-client.ts";
import { failRemote, handleInbound, type InboundDeps } from "./team/inbound.ts";
import { PendingLeaves } from "./team/leaves.ts";
import { alreadyInTeam, invitedTeam, newTeam, normalizeRelay } from "./team/lifecycle.ts";
import { announce, type TeamChange } from "./team/notice.ts";
import { presenceSource } from "./team/presence.ts";
import { Receipts } from "./team/receipts.ts";
import { remoteRouter } from "./team/router.ts";
import { clearTeam, deviceKeys, loadTeam, saveTeam, type TeamState } from "./team.ts";
import type { MessageRow } from "./types.ts";

/** Owns the team membership and the relay connection, and plugs them into the mailbox. */
export class TeamManager {
  readonly #ctx: DaemonContext;
  readonly #registry: Registry;
  readonly #mailbox: Mailbox;
  readonly #engine: DeliveryEngine;
  readonly #receipts: Receipts;
  readonly #leaves: PendingLeaves;
  readonly #deps: InboundDeps;
  #client: RelayClient | undefined;
  #heartbeat: NodeJS.Timeout | undefined;

  constructor(ctx: DaemonContext, registry: Registry, mailbox: Mailbox, engine: DeliveryEngine) {
    this.#ctx = ctx;
    this.#registry = registry;
    this.#mailbox = mailbox;
    this.#engine = engine;
    this.#receipts = new Receipts(ctx, registry, mailbox, () => this.#client);
    this.#leaves = new PendingLeaves(ctx);
    this.#deps = { ctx, registry, mailbox, engine, client: () => this.#client };
    ctx.events.subscribe((event) => {
      if (event.type === "agent") this.#client?.publishPresence();
      if (event.type === "delivery") this.#receipts.maybeReceipt(Number(event.delivery.id));
    });
  }

  get client(): RelayClient | undefined {
    return this.#client;
  }

  /** Reconnects to the team saved on disk, if any, and resumes leaves that never reached it. */
  resume(): void {
    const team = loadTeam(this.#ctx.paths);
    if (team)
      void this.#attach(team, { kind: "hello" }).catch((e) =>
        this.#ctx.log.warn("relay attach failed", { error: String(e) }),
      );
    this.#leaves.resume(team?.teamId);
  }

  async #attach(
    team: TeamState,
    mode: ConstructorParameters<typeof RelayClient>[3],
  ): Promise<void> {
    this.#client?.stop();
    const client = new RelayClient(this.#ctx, team, deviceKeys(this.#ctx.paths), mode);
    client.onInbound = (msg) => handleInbound(this.#deps, msg);
    client.onSent = (messageId, handle) => this.#mailbox.markRelaySent(messageId, handle);
    client.onFailed = (messageId, handle, note) => this.#failed(messageId, handle, note);
    client.presenceSource = presenceSource(this.#registry, this.#engine);
    this.#client = client;
    this.#mailbox.remote = remoteRouter(team, client, (handle, r) =>
      this.#receipts.park(handle, r),
    );
    client.onRoster = () => this.#receipts.unpark(client);
    clearInterval(this.#heartbeat);
    this.#heartbeat = setInterval(() => client.publishPresence(), 60_000);
    this.#heartbeat.unref();
    if (mode?.kind === "hello") {
      void client.start().catch(() => undefined);
      return;
    }
    try {
      await client.start();
    } catch (error) {
      // A refused create/join leaves no trace: agents keep their local addresses.
      client.stop();
      if (this.#client === client) {
        this.#client = undefined;
        this.#mailbox.remote = undefined;
        clearInterval(this.#heartbeat);
      }
      throw error;
    }
  }

  #announce(change: TeamChange, team: TeamState): void {
    announce(this.#deps, change, team);
  }

  #failed(messageId: string, handle: string, note: string): void {
    failRemote(this.#ctx, this.#mailbox, messageId, handle, note);
  }

  status(): Record<string, unknown> {
    const team = loadTeam(this.#ctx.paths);
    if (!team) return { team: null };
    const client = this.#client;
    const keys = deviceKeys(this.#ctx.paths);
    return {
      team: {
        name: team.teamName,
        id: team.teamId,
        relay: team.relay,
        handle: team.handle,
        admin: team.admin,
        connected: client?.connected ?? false,
        device: { id: keys.deviceId, fingerprint: fingerprint(keys.signPub) },
      },
      members: (client?.members() ?? []).map((m) => ({
        ...m,
        host: m.self ? hostname() : (client?.hostOf(m.deviceId) ?? m.deviceName ?? null),
      })),
      agents: client?.remoteAgents() ?? [],
    };
  }

  async create(
    name: string,
    relay: string | undefined,
    handle?: string,
    createToken?: string,
  ): Promise<Record<string, unknown>> {
    alreadyInTeam(loadTeam(this.#ctx.paths));
    const team = newTeam(this.#ctx, name, relay, handle);
    this.#receipts.leftovers(team.teamId);
    // Creating that team again makes a pending leave obsolete; if the create fails it is owed.
    const owed = this.#leaves.cancel(team.teamId);
    try {
      await this.#attach(team, { kind: "create", ...(createToken ? { createToken } : {}) });
    } catch (error) {
      if (owed) this.#leaves.owe(owed);
      throw error;
    }
    saveTeam(this.#ctx.paths, team);
    this.#announce("created", team);
    return this.status();
  }

  /**
   * A long invite (al1…, self-contained) and, unless disabled, a short code for the same invite
   * that the relay hands out once (sealed under a key derived from the code).
   */
  async invite(
    uses: number,
    ttlMs: number,
    opts: { code?: boolean; codeTtlMs?: number } = {},
  ): Promise<{
    invite: string;
    code?: string;
    codeExpiresAt?: string;
    relay: string;
    communityRelay: boolean;
  }> {
    // Inviting someone is how you start: without a team, one is created on the default relay.
    if (!loadTeam(this.#ctx.paths))
      await this.create(`${slugify(this.#ctx.config.handle, 20)}-team`, undefined);
    const team = loadTeam(this.#ctx.paths);
    if (!team || !this.#client) throw invalid("not connected to a team relay");
    if (!team.admin) throw invalid("only the team admin can create invites");
    const token = await this.#client.invite(uses, ttlMs);
    const keys = deviceKeys(this.#ctx.paths);
    const invite = encodeInvite({
      v: 1,
      relay: team.relay,
      teamId: team.teamId,
      teamName: team.teamName,
      token,
      teamKey: team.teamKey,
      by: { handle: team.handle, fingerprint: fingerprint(keys.signPub) },
    });
    const base = {
      invite,
      relay: team.relay,
      communityRelay: team.relay === defaultRelay(this.#ctx.config),
    };
    if (opts.code === false) return base;
    const code = newInviteCode();
    const codeExpiresAt = new Date(
      Date.now() + Math.min(opts.codeTtlMs ?? 15 * 60_000, ttlMs),
    ).toISOString();
    await this.#client.putCode(codeId(code), sealInvite(code, invite), codeExpiresAt);
    return { ...base, code, codeExpiresAt };
  }

  /** `relay` overrides the invite's address (same relay, reached differently, e.g. via a tunnel). */
  async join(
    inviteText: string,
    handle?: string,
    relay?: string,
  ): Promise<Record<string, unknown>> {
    alreadyInTeam(loadTeam(this.#ctx.paths));
    const { team, invite } = await invitedTeam(this.#ctx, inviteText, handle, relay);
    this.#receipts.leftovers(team.teamId);
    // Rejoining makes a pending remove for this team obsolete; the record goes first so a
    // retry already in flight sees it gone. If the join is refused, the leave is still owed.
    const owed = this.#leaves.cancel(team.teamId);
    try {
      await this.#attach(team, { kind: "join", token: invite.token });
    } catch (error) {
      if (owed) this.#leaves.owe(owed);
      throw error;
    }
    saveTeam(this.#ctx.paths, team);
    this.#announce("joined", team);
    return { ...this.status(), invitedBy: invite.by };
  }

  /** Points this device at another address for the team's relay (e.g. after moving it). */
  async setRelay(url: string): Promise<Record<string, unknown>> {
    const team = loadTeam(this.#ctx.paths);
    if (!team) throw invalid("not in a team");
    const next = { ...team, relay: normalizeRelay(url) };
    saveTeam(this.#ctx.paths, next);
    await this.#attach(next, { kind: "hello" });
    const deadline = Date.now() + 8_000;
    while (!this.#client?.connected && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 100));
    this.#announce("relay", next);
    return this.status();
  }

  leave(): void {
    const team = loadTeam(this.#ctx.paths);
    // Stop this client even if a new one is attached before the timer fires.
    const old = this.#client;
    old?.removeSelf();
    // The leave may not have reached the relay (outage, backoff): a retry takes it there as
    // soon as the relay is reachable, even after a restart. It starts once the old client is
    // down, so the relay does not take its hello for a reconnect and replace the old socket.
    const pending = team ? this.#leaves.record(team) : undefined;
    setTimeout(() => {
      old?.stop();
      try {
        if (pending) this.#leaves.start(pending);
      } catch {
        // daemon is closing: the retry resumes at its next start
      }
    }, 300).unref();
    this.#client = undefined;
    this.#mailbox.remote = undefined;
    // Receipts wait (in the outbox and held) in case this machine re-joins the same team.
    if (team) this.#receipts.leftTeam(team.teamId);
    clearInterval(this.#heartbeat);
    clearTeam(this.#ctx.paths);
    this.#ctx.store.run("DELETE FROM members");
    const unsent = this.#ctx.store.all<{ message_id: string; handle: string }>(
      "SELECT DISTINCT message_id, handle FROM outbox WHERE message_id IS NOT NULL AND handle IS NOT NULL",
    );
    this.#ctx.store.run("DELETE FROM outbox WHERE message_id IS NOT NULL");
    const note = `not sent: this machine left team ${safeField(team?.teamName, 64) ?? "?"}`;
    for (const r of unsent) this.#failed(r.message_id, r.handle, note);
    if (team) this.#announce("left", team);
  }

  stop(): void {
    clearInterval(this.#heartbeat);
    this.#client?.stop();
    this.#leaves.stop();
  }

  /** Messages from teammates carry this device's identity in their receipts. */
  originOf(message: MessageRow): string | undefined {
    return message.trust === "teammate" ? remoteHandleOf(message.from_addr) : undefined;
  }
}
