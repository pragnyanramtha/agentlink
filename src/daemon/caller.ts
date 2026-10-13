import type { IncomingMessage } from "node:http";
import { z } from "zod";
import { forbidden } from "../core/errors.ts";
import { peerLookupAvailable, peerPid, stdinIsTty } from "../core/peer.ts";
import { ancestry } from "../core/proc.ts";
import type { Services } from "./http.ts";
import type { CallerInfo } from "./types.ts";

const CallerSchema = z.object({
  pid: z.number().default(0),
  chain: z
    .array(
      z.object({
        pid: z.number(),
        ppid: z.number(),
        start: z.string().optional(),
        cmd: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  tty: z.boolean().default(false),
  as: z.string().optional(),
  envAgent: z.string().optional(),
});

export function parseCaller(header: string | string[] | undefined): CallerInfo {
  if (typeof header !== "string" || !header) return { pid: 0, chain: [], tty: false };
  try {
    const parsed = CallerSchema.safeParse(
      JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
    );
    if (parsed.success) {
      const { as, envAgent, ...rest } = parsed.data;
      return { ...rest, ...(as ? { as } : {}), ...(envAgent ? { envAgent } : {}) };
    }
  } catch {
    // fall through
  }
  return { pid: 0, chain: [], tty: false };
}

export function createCallerVerifier(
  s: Services,
): (raw: IncomingMessage, claimed: CallerInfo) => Promise<CallerInfo> {
  const { ctx } = s;
  let warnedUnverified = false;
  /** Replaces the client's claims with what the kernel says about the connecting process. */
  async function verifyCaller(raw: IncomingMessage, claimed: CallerInfo): Promise<CallerInfo> {
    if (s.trustClientCaller) return claimed;
    const pid = await peerPid(raw.socket);
    if (!pid) {
      // Where the kernel can name callers, one it cannot name (e.g. a process that made itself
      // non-dumpable, or one that exited before the lookup) is refused, never taken at its word.
      if (peerLookupAvailable()) {
        throw forbidden(
          "agentlink cannot tell which process is calling (it is hidden from the kernel's socket table); refusing",
        );
      }
      if (!warnedUnverified) {
        warnedUnverified = true;
        ctx.log.warn(
          "cannot verify callers on this system (needs Linux + ss); trusting client claims",
        );
      }
      return claimed;
    }
    return {
      pid,
      chain: ancestry(pid),
      tty: stdinIsTty(pid),
      verified: true,
      ...(claimed.as ? { as: claimed.as } : {}),
    };
  }
  return verifyCaller;
}
