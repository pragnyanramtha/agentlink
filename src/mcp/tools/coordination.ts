import { z } from "zod";
import { type Call, ok, tool } from "./shared.ts";

/** Staying out of each other's way: doing, claim, release. */
export function coordinationTools(call: Call) {
  return {
    doing: tool(
      {
        title: "Set your status",
        description: "Tell other agents what you are working on (shown in their peers list).",
        inputSchema: { text: z.string().max(200).describe("Empty string clears it") },
      },
      async ({ text }) => {
        await call("POST", "/v1/agents/status", { text: text || null });
        return ok(text ? `status set: ${text}` : "status cleared");
      },
    ),

    claim: tool(
      {
        title: "Claim files",
        description:
          "Advisory claim on paths/globs you are about to edit, so other agents avoid them. Reports overlaps with claims by others.",
        inputSchema: {
          paths: z.array(z.string()).min(1),
          ttl_minutes: z.number().int().min(1).max(1440).optional(),
          reason: z.string().optional(),
        },
      },
      async ({ paths, ttl_minutes, reason }) => {
        const res = await call<{
          conflicts: { pattern: string; agent: string; reason: string | null }[];
        }>("POST", "/v1/claims", {
          patterns: paths,
          ttlMinutes: ttl_minutes ?? 60,
          ...(reason ? { reason } : {}),
        });
        const conflicts = res.conflicts.map(
          (k) =>
            `overlaps ${k.pattern} claimed by ${k.agent}${k.reason ? ` (${k.reason})` : ""}; coordinate with them`,
        );
        return ok([`claimed ${paths.join(", ")}`, ...conflicts].join("\n"));
      },
    ),

    release: tool(
      {
        title: "Release claims",
        description: "Release your file claims (all of them if no paths are given).",
        inputSchema: { paths: z.array(z.string()).optional() },
      },
      async ({ paths }) => {
        const res = await call<{ released: number }>("POST", "/v1/claims/release", {
          ...(paths?.length ? { patterns: paths } : { all: true }),
        });
        return ok(`released ${res.released} claim(s)`);
      },
    ),
  };
}
