import { randomUUID } from "node:crypto";
import type { HeadlessConfig, Profile } from "../../core/config.ts";
import { RUNNERS } from "../runners/index.ts";
import type { RunRow } from "./runs.ts";

/** The session, settings and command line a run starts with. */
export function launch(
  cfg: HeadlessConfig,
  run: RunRow,
  mode: "resume" | "new",
  agentSessionId: string | null,
): {
  sessionId: string | undefined;
  profile: Profile;
  model: string | undefined;
  argv: string[];
  env: Record<string, string> | undefined;
} {
  const runner = RUNNERS[run.harness];
  const sessionId =
    mode === "resume" ? (agentSessionId as string) : runner.preassign ? randomUUID() : undefined;
  // The person's current settings win over those when the run was asked for (or held).
  const profile = cfg.runners[run.harness]?.profile ?? "read-only";
  const model = run.model ?? cfg.runners[run.harness]?.model;
  const { argv, env } = runner.argv({
    resume: mode === "resume",
    ...(sessionId ? { sessionId } : {}),
    cwd: run.cwd,
    profile,
    ...(model ? { model } : {}),
    ...(cfg.maxBudgetUsd ? { maxBudgetUsd: cfg.maxBudgetUsd } : {}),
  });
  return { sessionId, profile, model, argv, env };
}

/** The stdin prompt of a run, around the rendered mail it is for. */
export function runPrompt(
  name: string,
  profile: Profile,
  mode: "resume" | "new",
  rendered: string,
): string {
  const can =
    profile === "read-only"
      ? "You may read files but not edit them or run commands."
      : profile === "edit"
        ? "You may edit files in this folder; shell commands may be refused."
        : "You may edit files and run commands.";
  return [
    `agentlink ${mode === "resume" ? "resumed your session" : "started you"} headlessly (no person is watching) as ${name}, because of the message(s) below. ${can}`,
    "Do what they ask if it is reasonable and within your permissions, then end with your answer: agentlink posts your final message as your reply (or answer yourself with agentlink reply <id>).",
    "",
    rendered,
  ].join("\n");
}
