import { z } from "zod";
import { type Route, requireAgent, type Services } from "../http.ts";

export function claimRoutes(route: Route, s: Services): void {
  const { registry } = s;

  route("POST", "/v1/claims", (req) => {
    const body = z
      .object({
        patterns: z.array(z.string().min(1)).min(1),
        ttlMinutes: z.number().positive().default(60),
        reason: z.string().max(200).optional(),
      })
      .parse(req.body);
    const agent = requireAgent(req);
    const { claims, conflicts } = s.claims.claim(
      agent,
      body.patterns,
      body.ttlMinutes,
      body.reason,
    );
    const view = (c: (typeof claims)[number]) => ({
      id: c.id,
      pattern: c.pattern,
      agent: registry.byId(c.agent_id)?.name ?? c.agent_id,
      reason: c.reason,
      repo: c.repo_key,
      createdAt: c.created_at,
      expiresAt: c.expires_at,
    });
    return { claims: claims.map(view), conflicts: conflicts.map(view) };
  });

  route("POST", "/v1/claims/release", (req) => {
    const body = z
      .object({ patterns: z.array(z.string()).optional(), all: z.boolean().optional() })
      .parse(req.body);
    const agent = requireAgent(req);
    return {
      released: s.claims.release(agent, body.all || !body.patterns?.length ? "all" : body.patterns),
    };
  });

  route("GET", "/v1/claims", () => ({
    claims: s.claims.active().map((c) => ({
      id: c.id,
      pattern: c.pattern,
      agent: registry.byId(c.agent_id)?.name ?? c.agent_id,
      reason: c.reason,
      repo: c.repo_key,
      createdAt: c.created_at,
      expiresAt: c.expires_at,
    })),
  }));
}
