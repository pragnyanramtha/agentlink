import { z } from "zod";
import { KINDS } from "../../core/envelope.ts";
import { invalid } from "../../core/errors.ts";
import { DEFAULT_POLICY, POLICY_ACTIONS, TRUSTS } from "../../core/policy.ts";
import { didYouMean } from "../../core/suggest.ts";
import { parseRunRef } from "../headless.ts";
import { type Route, requireHuman, type Services, viewer } from "../http.ts";
import { agentView } from "../registry.ts";
import type { AgentRow } from "../types.ts";
import type { Views } from "./shared.ts";

export function adminRoutes(route: Route, s: Services, v: Views): void {
  const { ctx, registry, mailbox, engine } = s;
  const { itemView } = v;

  route("GET", "/v1/policy", () => ({
    defaults: DEFAULT_POLICY,
    overrides: ctx.store.all(
      "SELECT scope, kind, action FROM policy_overrides ORDER BY scope, kind",
    ),
  }));

  route("POST", "/v1/policy", (req) => {
    requireHuman(req);
    const body = z
      .object({
        scope: z.string().min(1),
        kind: z.enum(KINDS),
        action: z.enum(POLICY_ACTIONS).nullable(),
      })
      .parse(req.body);
    const members = s.team.client?.handles() ?? [];
    if (!(TRUSTS as readonly string[]).includes(body.scope) && !members.includes(body.scope)) {
      throw invalid(
        `unknown policy scope "${body.scope}"${didYouMean(body.scope, [...TRUSTS, ...members])}; use ${TRUSTS.join(", ")}${members.length ? `, or a teammate (${members.join(", ")})` : ""}`,
      );
    }
    if (body.action === null) {
      ctx.store.run(
        "DELETE FROM policy_overrides WHERE scope = ? AND kind = ?",
        body.scope,
        body.kind,
      );
    } else {
      ctx.store.run(
        `INSERT INTO policy_overrides (scope, kind, action) VALUES (?, ?, ?)
         ON CONFLICT(scope, kind) DO UPDATE SET action = excluded.action`,
        body.scope,
        body.kind,
        body.action,
      );
    }
    return { ok: true };
  });

  route("GET", "/v1/approvals", (req) => {
    requireHuman(req, false);
    return {
      items: [...mailbox.held().map((i) => itemView(i, viewer(req))), ...s.headless.approvals()],
    };
  });

  route("POST", "/v1/approvals/:id", (req) => {
    requireHuman(req);
    const body = z.object({ decision: z.enum(["approve", "deny"]) }).parse(req.body);
    const raw = String(req.params.id).replace(/^#/, "");
    // Held headless runs are R<n> (agentlink approve R12).
    if (/^r\d+$/i.test(raw)) {
      const run = s.headless.decide(parseRunRef(raw) as number, body.decision, ctx.config.handle);
      return { run: s.headless.view(run) };
    }
    let deliveryId = Number(raw);
    if (!/^\d+$/.test(raw)) {
      const all = mailbox.deliveriesOf(mailbox.resolveMessage(raw).id);
      const held = all.filter((d) => d.state === "held" && d.method !== "relay");
      if (held.length !== 1) {
        const there = all.find((d) => d.state === "held");
        throw invalid(
          held.length === 0
            ? there
              ? `message ${raw} is ${String(mailbox.deliveryView(there).note)}; nothing here to decide`
              : `message ${raw} has nothing held (see: agentlink approvals)`
            : `message ${raw} is held for several recipients; use one of #${held.map((d) => d.id).join(", #")}`,
        );
      }
      deliveryId = (held[0] as { id: number }).id;
    }
    const item = mailbox.decide(deliveryId, body.decision, ctx.config.handle);
    if (body.decision === "approve") engine.onQueued([item]);
    return { item: itemView(item, viewer(req)) };
  });

  route("POST", "/v1/control", (req) => {
    const body = z
      .object({
        action: z.enum(["pause", "resume", "mute", "unmute"]),
        agent: z.string().optional(),
      })
      .parse(req.body);
    if (body.action !== "pause") requireHuman(req);
    if (body.action === "pause" || body.action === "resume") {
      ctx.store.setMeta("paused", body.action === "pause" ? "1" : undefined);
      if (body.action === "pause") s.headless.pauseAll();
      else s.headless.resume();
      engine.refreshAll();
      if (body.action === "resume") for (const a of registry.list()) engine.maybeWake(a);
      ctx.events.publish({ type: "notice", level: "info", text: `agentlink ${body.action}d` });
      return { paused: body.action === "pause" };
    }
    if (!body.agent) throw invalid("which agent?");
    const agent = registry.require(body.agent);
    registry.setMuted(agent.id, body.action === "mute");
    if (body.action === "unmute") engine.maybeWake(registry.byId(agent.id) as AgentRow);
    return { agent: agentView(registry.byId(agent.id) as AgentRow) };
  });
}
