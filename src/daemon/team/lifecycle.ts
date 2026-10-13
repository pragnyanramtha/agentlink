import { hostname } from "node:os";
import { slugify } from "../../core/addr.ts";
import { defaultRelay } from "../../core/config.ts";
import { newTeamKey, randomToken } from "../../core/crypto.ts";
import { invalid } from "../../core/errors.ts";
import { codeId, INVITE_CODE_RE, normalizeCode, openInvite } from "../../core/invite-code.ts";
import { safeField } from "../../core/sanitize.ts";
import { decodeInvite } from "../../relay/protocol.ts";
import type { DaemonContext } from "../context.ts";
import { fetchCode } from "../relay-client.ts";
import type { TeamState } from "../team.ts";

/** A new team this machine administers, on `relay` (default: the configured one). */
export function newTeam(
  ctx: DaemonContext,
  name: string,
  relay: string | undefined,
  handle?: string,
): TeamState {
  return {
    relay: normalizeRelay(relay ?? defaultRelay(ctx.config)),
    teamId: `${slugify(name, 24)}-${randomToken(6)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")}`.slice(0, 48),
    teamName: slugify(name, 32),
    teamKey: newTeamKey(),
    handle: slugify(handle ?? ctx.config.handle, 32),
    admin: true,
    joinedAt: new Date().toISOString(),
  };
}

/**
 * The team an invite (or a short code, redeemed at the relay) is for. `relay` overrides the
 * invite's address (same relay, reached differently, e.g. via a tunnel).
 */
export async function invitedTeam(
  ctx: DaemonContext,
  inviteText: string,
  handle?: string,
  relay?: string,
): Promise<{ team: TeamState; invite: ReturnType<typeof decodeInvite> }> {
  // A short code is redeemed at the relay (once) for the full invite.
  if (INVITE_CODE_RE.test(normalizeCode(inviteText))) {
    const code = normalizeCode(inviteText);
    const at = normalizeRelay(relay ?? defaultRelay(ctx.config));
    const box = await fetchCode(at, codeId(code)).catch((error: Error) => {
      throw invalid(
        `${error.message}${relay ? "" : ` (if the team uses another relay: --relay <url>)`}`,
      );
    });
    inviteText = openInvite(code, box);
    relay = at;
  }
  let invite: ReturnType<typeof decodeInvite>;
  try {
    invite = decodeInvite(inviteText);
  } catch {
    throw invalid("that invite is incomplete or damaged; copy the whole al1.… string again");
  }
  // Handles must be unique per device; joining your own team from a second machine gets
  // "<you>-<hostname>" unless you pick a name.
  const base = slugify(ctx.config.handle, 24);
  const fallback = base === invite.by.handle ? `${base}-${slugify(hostname(), 16)}` : base;
  const team: TeamState = {
    relay: relay ? normalizeRelay(relay) : invite.relay,
    teamId: invite.teamId,
    teamName: invite.teamName,
    teamKey: invite.teamKey,
    handle: slugify(handle ?? fallback, 40),
    admin: false,
    joinedAt: new Date().toISOString(),
  };
  return { team, invite };
}

/** Leaving is for people only, so an agent is told to ask for it. */
export function alreadyInTeam(team: TeamState | undefined): void {
  if (team)
    throw invalid(
      `this machine is already in team ${safeField(team.teamName, 64)}; to switch, ask your user to run \`agentlink team leave\` in a terminal (agents cannot), then try again`,
    );
}

export function normalizeRelay(url: string): string {
  const u = url.trim().replace(/\/+$/, "");
  if (/^wss?:\/\//.test(u)) return u;
  if (/^https?:\/\//.test(u)) return u.replace(/^http/, "ws");
  return `ws://${u}`;
}
