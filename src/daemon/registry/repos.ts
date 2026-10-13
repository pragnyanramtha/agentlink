import { type RepoInfo, repoInfo, repoInfoAsync } from "../../core/git.ts";

const REPO_TTL_MS = 60_000;

/** The git repo of each folder agents register in, read ahead and kept for a minute. */
export class RepoCache {
  readonly #repos = new Map<string, { at: number; info: RepoInfo }>();
  readonly #reading = new Map<string, Promise<void>>();

  /**
   * Up to 4 `git` runs: request paths read them ahead (warm), so this only blocks for a
   * folder never read (callers outside a request). An older answer is used while a new one is read.
   */
  info(cwd: string): RepoInfo {
    const hit = this.#repos.get(cwd);
    if (hit) {
      if (Date.now() - hit.at >= REPO_TTL_MS) void this.warm(cwd, true);
      return hit.info;
    }
    const info = repoInfo(cwd);
    this.#remember(cwd, info);
    return info;
  }

  #remember(cwd: string, info: RepoInfo): void {
    if (this.#repos.size > 500) this.#repos.delete(this.#repos.keys().next().value as string);
    this.#repos.delete(cwd);
    this.#repos.set(cwd, { at: Date.now(), info });
  }

  /**
   * Reads `cwd`'s repo ahead of a registration without blocking the daemon (`refresh`: unless
   * read within the last minute; else only if never read).
   */
  warm(cwd: string, refresh: boolean): Promise<void> {
    const hit = this.#repos.get(cwd);
    if (hit && (!refresh || Date.now() - hit.at < REPO_TTL_MS)) return Promise.resolve();
    let reading = this.#reading.get(cwd);
    if (!reading) {
      reading = repoInfoAsync(cwd)
        .then((info) => this.#remember(cwd, info))
        .finally(() => this.#reading.delete(cwd));
      this.#reading.set(cwd, reading);
    }
    return reading;
  }
}
