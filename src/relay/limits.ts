import type { IncomingMessage } from "node:http";
import { isIPv6 } from "node:net";

/** The longest rate-limit window in use (team creation, per hour). */
const BUCKET_MAX_WINDOW_MS = 3600_000;

export const QUEUE_TTL_MS = 7 * 24 * 3600_000;
export const MAX_QUEUE_PER_DEVICE = 5_000;
export const MAX_QUEUE_BYTES_PER_DEVICE = 100 * 1024 * 1024;
/** Drop reports kept for an offline sender device (oldest forgotten first). */
export const MAX_DROPPED_PER_DEVICE = 5_000;
export const RATE_PER_MINUTE = 600;
export const FRAMES_PER_MINUTE = 1_200;
export const ACKS_PER_MINUTE = 100_000;
/** Queued messages a device may ask to have sent again (each costs the relay a full send). */
export const REPLAYS_PER_MINUTE = 2_000;
export const BYTES_PER_MINUTE = 50 * 1024 * 1024;
export const MAX_PRESENCE_BYTES = 64 * 1024;
// Quotas for a public relay (anyone may create a team).
export const MAX_TEAMS = 10_000;
export const MAX_DEVICES_PER_TEAM = 100;
export const MAX_QUEUE_BYTES_PER_TEAM = 500 * 1024 * 1024;
export const TEAMS_PER_IP_PER_HOUR = 5;

/** Per-connection counters, reset at the start of every rate-limit window. */
export interface Meter {
  sentThisMinute: number;
  minute: number;
  framesThisMinute: number;
  acksThisMinute: number;
  replaysThisMinute: number;
  bytesThisMinute: number;
}

export type Budget = (key: string, max: number, windowMs: number) => boolean;

// Per-IP budgets for unauthenticated or costly operations (reset every minute / hour).
export function createBudget(): Budget {
  const buckets = new Map<string, { at: number; n: number }>();
  return (key, max, windowMs) => {
    const now = Date.now();
    const b = buckets.get(key);
    if (!b || now - b.at > windowMs) {
      if (buckets.size >= 50_000) {
        for (const [k, v] of buckets) if (now - v.at > BUCKET_MAX_WINDOW_MS) buckets.delete(k);
        if (buckets.size >= 50_000) return false; // still full of live budgets: refuse, don't reset them
      }
      buckets.set(key, { at: now, n: 1 });
      return true;
    }
    return ++b.n <= max;
  };
}

/** Starts the counters over when a new rate-limit window has begun. */
export function resetWindow(m: Meter, windowMs: number): void {
  const minute = Math.floor(Date.now() / windowMs);
  if (m.minute !== minute) {
    m.minute = minute;
    m.sentThisMinute = 0;
    m.framesThisMinute = 0;
    m.acksThisMinute = 0;
    m.replaysThisMinute = 0;
    m.bytesThisMinute = 0;
  }
}

/** Client address (from X-Forwarded-For when a local reverse proxy is in front). */
export function clientAddress(req: IncomingMessage): string {
  const direct = req.socket.remoteAddress ?? "";
  const fromProxy = direct === "127.0.0.1" || direct === "::1" || direct === "::ffff:127.0.0.1";
  // Behind local proxies (Caddy, cloudflared) the client is the nearest public address they report.
  const forwarded = fromProxy
    ? [
        String(req.headers["cf-connecting-ip"] ?? ""),
        ...String(req.headers["x-forwarded-for"] ?? "")
          .split(",")
          .reverse(),
      ]
        .map((a) => a.trim())
        .find((a) => a && !isPrivateAddress(a))
    : undefined;
  return fromProxy && forwarded ? forwarded : direct;
}

/**
 * The key per-IP budgets are counted under: IPv4 (and IPv4-mapped IPv6) per address, other IPv6
 * per /64, since one subscriber usually controls a whole /64.
 */
export function rateKey(ip: string): string {
  const a = ip.trim().toLowerCase().replace(/%.*$/, "");
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) return mapped[1] as string;
  if (!isIPv6(a)) return ip;
  let s = a;
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (v4) {
    const [b0, b1, b2, b3] = v4.slice(1).map(Number) as [number, number, number, number];
    s = `${s.slice(0, v4.index)}${((b0 << 8) | b1).toString(16)}:${((b2 << 8) | b3).toString(16)}`;
  }
  const [head = "", tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups =
    tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill("0"), ...t];
  return `${groups
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(":")}::/64`;
}

function isPrivateAddress(address: string): boolean {
  const a = address.replace(/^::ffff:/, "");
  return (
    /^(127\.|10\.|192\.168\.|169\.254\.)/.test(a) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) ||
    a === "::1" ||
    /^f[cd]/i.test(a) ||
    /^fe80:/i.test(a)
  );
}
