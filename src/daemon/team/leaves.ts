import type { DaemonContext } from "../context.ts";
import { LeaveClient } from "../relay-client.ts";
import { deviceKeys, type TeamState } from "../team.ts";

/** A leave that still has to reach its relay: everything a signed hello needs. */
export type PendingLeave = { relay: string; teamId: string; teamName?: string; handle?: string };

/** Leaves that could not reach their relay yet, kept on disk and retried until they do. */
export class PendingLeaves {
  readonly #ctx: DaemonContext;
  /** Retries for leaves that could not reach the relay yet, by team id. */
  readonly #leavers = new Map<string, LeaveClient>();
  #stopped = false;

  constructor(ctx: DaemonContext) {
    this.#ctx = ctx;
  }

  /** Resumes leaves that never reached their relay, except for `teamId` (joined again). */
  resume(teamId: string | undefined): void {
    for (const row of this.#ctx.store.all<{ team_id: string; record: string }>(
      "SELECT team_id, record FROM pending_leaves",
    )) {
      if (row.team_id === teamId) {
        this.#ctx.store.run("DELETE FROM pending_leaves WHERE team_id = ?", row.team_id);
        continue; // back on that team already
      }
      try {
        this.start(JSON.parse(row.record) as PendingLeave);
      } catch {
        this.#ctx.store.run("DELETE FROM pending_leaves WHERE team_id = ?", row.team_id);
      }
    }
  }

  /** Starts (once) the retry that takes a leave to its relay; `onDone` deletes the record. */
  start(leave: PendingLeave): void {
    if (this.#stopped || this.#leavers.has(leave.teamId)) return;
    if (!this.#ctx.store.get("SELECT 1 FROM pending_leaves WHERE team_id = ?", leave.teamId))
      return; // cancelled while it waited to start (e.g. a quick re-join)
    const leaver = new LeaveClient(this.#ctx, leave, deviceKeys(this.#ctx.paths));
    leaver.wanted = () =>
      !!this.#ctx.store.get("SELECT 1 FROM pending_leaves WHERE team_id = ?", leave.teamId);
    leaver.onDone = () => {
      this.#leavers.delete(leave.teamId);
      this.#ctx.store.run("DELETE FROM pending_leaves WHERE team_id = ?", leave.teamId);
    };
    this.#leavers.set(leave.teamId, leaver);
    leaver.start();
  }

  /** Records a leave that still has to reach the relay (the retry is started by the caller). */
  record(team: TeamState): PendingLeave {
    const leave: PendingLeave = {
      relay: team.relay,
      teamId: team.teamId,
      teamName: team.teamName,
      handle: team.handle,
    };
    this.#ctx.store.run(
      "INSERT OR REPLACE INTO pending_leaves (team_id, record, at) VALUES (?, ?, ?)",
      team.teamId,
      JSON.stringify(leave),
      new Date().toISOString(),
    );
    return leave;
  }

  /**
   * Stops a leave retry for `teamId` and deletes its record (the machine joined it again),
   * returning the record so a failed join can put it back.
   */
  cancel(teamId: string): PendingLeave | undefined {
    const leaver = this.#leavers.get(teamId);
    this.#leavers.delete(teamId);
    leaver?.stop();
    const row = this.#ctx.store.get<{ record: string }>(
      "SELECT record FROM pending_leaves WHERE team_id = ?",
      teamId,
    );
    this.#ctx.store.run("DELETE FROM pending_leaves WHERE team_id = ?", teamId);
    try {
      return row ? (JSON.parse(row.record) as PendingLeave) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Puts a leave back on record and resumes its retry (a re-join of that team failed). */
  owe(leave: PendingLeave): void {
    this.#ctx.store.run(
      "INSERT OR REPLACE INTO pending_leaves (team_id, record, at) VALUES (?, ?, ?)",
      leave.teamId,
      JSON.stringify(leave),
      new Date().toISOString(),
    );
    this.start(leave);
  }

  stop(): void {
    this.#stopped = true;
    for (const leaver of this.#leavers.values()) leaver.stop();
  }
}
