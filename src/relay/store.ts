import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SignedMember } from "./protocol.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS teams (id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS devices (
  team_id TEXT NOT NULL, device_id TEXT NOT NULL, sign_pub TEXT NOT NULL, member TEXT NOT NULL,
  admin INTEGER NOT NULL DEFAULT 0, joined_at TEXT NOT NULL, removed_at TEXT,
  PRIMARY KEY (team_id, device_id)
);
CREATE TABLE IF NOT EXISTS invites (
  team_id TEXT NOT NULL, token_hash TEXT NOT NULL, expires_at TEXT NOT NULL, uses_left INTEGER NOT NULL,
  created_by TEXT NOT NULL, PRIMARY KEY (team_id, token_hash)
);
CREATE TABLE IF NOT EXISTS queue (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL, to_device TEXT NOT NULL, from_device TEXT NOT NULL,
  blob TEXT NOT NULL, bytes INTEGER NOT NULL, at TEXT NOT NULL, frame_id TEXT
);
CREATE INDEX IF NOT EXISTS queue_to ON queue(team_id, to_device, at);
CREATE TABLE IF NOT EXISTS dropped (
  team_id TEXT NOT NULL, device_id TEXT NOT NULL, frame_id TEXT NOT NULL, reason TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS dropped_to ON dropped(team_id, device_id, at);
CREATE TABLE IF NOT EXISTS presence (
  team_id TEXT NOT NULL, device_id TEXT NOT NULL, box TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (team_id, device_id)
);
CREATE TABLE IF NOT EXISTS seen_nonces (nonce TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS codes (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL, box TEXT NOT NULL, expires_at TEXT NOT NULL
);
`;

type Param = string | number | null;

/** The relay's SQLite database in `dataDir` (owner-only), with the schema applied. */
export class RelayStore {
  readonly #db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700);
    for (const f of ["relay.db", "relay.db-wal", "relay.db-shm"]) {
      try {
        chmodSync(join(dataDir, f), 0o600);
      } catch {
        // not created yet
      }
    }
    const db = new DatabaseSync(join(dataDir, "relay.db"));
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec(SCHEMA);
    // Queues created before drop reports lack the sender's frame id.
    if (
      !(db.prepare("PRAGMA table_info(queue)").all() as { name: string }[]).some(
        (c) => c.name === "frame_id",
      )
    )
      db.exec("ALTER TABLE queue ADD COLUMN frame_id TEXT");
    this.#db = db;
  }

  q<T>(sql: string, ...p: Param[]): T[] {
    return this.#db.prepare(sql).all(...p) as T[];
  }

  one<T>(sql: string, ...p: Param[]): T | undefined {
    return this.#db.prepare(sql).get(...p) as T | undefined;
  }

  run(sql: string, ...p: Param[]): void {
    this.#db.prepare(sql).run(...p);
  }

  /** Current members of a team (oldest first) and which of their devices are admins. */
  roster(teamId: string): { roster: SignedMember[]; admins: string[] } {
    const rows = this.q<{ member: string; admin: number; device_id: string }>(
      "SELECT member, admin, device_id FROM devices WHERE team_id = ? AND removed_at IS NULL ORDER BY joined_at",
      teamId,
    );
    return {
      roster: rows.map((r) => JSON.parse(r.member) as SignedMember),
      admins: rows.filter((r) => r.admin === 1).map((r) => r.device_id),
    };
  }

  close(): void {
    this.#db.close();
  }
}
