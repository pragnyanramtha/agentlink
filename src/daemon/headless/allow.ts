import { realpathSync, statSync } from "node:fs";
import { HARNESSES, type Harness, type HeadlessConfig } from "../../core/config.ts";
import { forbidden, invalid } from "../../core/errors.ts";
import { homeShort } from "../../core/identity.ts";
import { executable } from "../runners/index.ts";

const isHarness = (tool: string): tool is Harness =>
  (HARNESSES as readonly string[]).includes(tool);

export function runnerBin(cfg: HeadlessConfig, harness: Harness): string | undefined {
  const path = process.env[`AGENTLINK_${harness.toUpperCase()}_BIN`] || cfg.runners[harness]?.bin;
  return path && executable(path) ? path : undefined;
}

/** The real directory, if it is inside an allowed root. */
function inRoots(roots: readonly string[], dir: string | null): string | undefined {
  if (!dir) return undefined;
  let real: string;
  try {
    real = realpathSync(dir);
    if (!statSync(real).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  for (const root of roots) {
    try {
      const r = realpathSync(root);
      if (real === r || real.startsWith(r.endsWith("/") ? r : `${r}/`)) return real;
    } catch {
      // a root that no longer exists allows nothing
    }
  }
  return undefined;
}

/** Throws unless a run of `harness` may start in `dir` now; returns the real directory. */
export function checkRun(
  cfg: HeadlessConfig,
  harness: string,
  dir: string | null,
  paused: () => boolean,
): string {
  if (!cfg.enabled)
    throw forbidden("headless runs are off on this machine (a person can enable them)");
  if (!isHarness(harness)) throw invalid(`agentlink cannot run ${harness} headlessly`);
  if (!cfg.runners[harness]?.enabled)
    throw forbidden(`headless ${harness} runs are not enabled on this machine`);
  if (paused()) throw forbidden("agentlink is paused");
  const real = inRoots(cfg.roots, dir);
  if (!real)
    throw forbidden(
      `${dir ? homeShort(dir) : "its folder"} is outside the folders allowed for headless runs`,
    );
  if (!runnerBin(cfg, harness)) throw invalid(`the ${harness} binary was not found`);
  return real;
}
