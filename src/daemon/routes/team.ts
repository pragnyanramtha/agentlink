import { z } from "zod";
import { type Route, requireHuman, type Services } from "../http.ts";

export function teamRoutes(route: Route, s: Services): void {
  route("GET", "/v1/team", () => s.team.status());

  route("POST", "/v1/team/create", async (req) => {
    // Agents may do this when their user asks; their CLI's permission prompt confirms it.
    const body = z
      .object({
        name: z.string().min(1),
        relay: z.string().min(1).optional(),
        handle: z.string().optional(),
        createToken: z.string().optional(),
      })
      .parse(req.body);
    return s.team.create(body.name, body.relay, body.handle, body.createToken);
  });

  route("POST", "/v1/team/invite", async (req) => {
    // Agents may do this when their user asks; their CLI's permission prompt confirms it.
    const body = z
      .object({
        uses: z.number().int().min(1).max(100).default(1),
        ttlMs: z
          .number()
          .int()
          .positive()
          .default(24 * 3600_000),
        code: z.boolean().default(true),
      })
      .parse(req.body);
    return s.team.invite(body.uses, body.ttlMs, { code: body.code });
  });

  route("POST", "/v1/team/join", async (req) => {
    // Agents may do this when their user asks; their CLI's permission prompt confirms it.
    const body = z
      .object({
        invite: z.string().min(1),
        handle: z.string().optional(),
        relay: z.string().optional(),
      })
      .parse(req.body);
    return s.team.join(body.invite, body.handle, body.relay);
  });

  route("POST", "/v1/team/relay", async (req) => {
    requireHuman(req, false);
    const body = z.object({ url: z.string().min(1) }).parse(req.body);
    return s.team.setRelay(body.url);
  });

  route("POST", "/v1/team/leave", (req) => {
    requireHuman(req, false);
    s.team.leave();
    return { ok: true };
  });
}
