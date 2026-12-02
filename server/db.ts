import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import logger from "./logger.js";

const dataPath = process.env.DATA_PATH ?? "/app/data";
mkdirSync(resolve(dataPath), { recursive: true });

const dbPath = process.env.DB_PATH ?? "/app/data/brick.db";
mkdirSync(dirname(resolve(dbPath)), { recursive: true });

const sqlite = new Database(dbPath);
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

// =============================================================================
// Slow-query instrumentation.
//
// better-sqlite3 is synchronous native code with no OpenTelemetry
// instrumentation, so statement execution is timed here instead. The wrapper
// is transparent: same synchronous semantics, same return values. Bound
// parameter values are never logged (only the SQL text, truncated).
// =============================================================================
const SLOW_QUERY_THRESHOLD_MS = Number(process.env.SLOW_QUERY_THRESHOLD_MS || 100);
const SQL_LOG_MAX_LENGTH = 200;
const TIMED_STATEMENT_METHODS = new Set(["run", "get", "all", "iterate"]);

type RawStatement = Database.Statement<unknown[], unknown>;
type RawPrepare = (sql: string, ...params: unknown[]) => RawStatement;

function truncateSql(sql: string): string {
  return sql.length > SQL_LOG_MAX_LENGTH ? `${sql.slice(0, SQL_LOG_MAX_LENGTH)}…` : sql;
}

function recordIfSlow(sql: string, startedAt: number): void {
  const durationMs = performance.now() - startedAt;
  if (durationMs >= SLOW_QUERY_THRESHOLD_MS) {
    logger.warn(
      { slowQuery: { durationMs: Math.round(durationMs * 100) / 100, sql: truncateSql(sql) } },
      "Slow SQL statement",
    );
  }
}

function instrumentStatement(statement: RawStatement, sql: string): RawStatement {
  return new Proxy(statement, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function" || !TIMED_STATEMENT_METHODS.has(String(prop))) {
        return value;
      }
      return (...args: unknown[]) => {
        const startedAt = performance.now();
        try {
          return Reflect.apply(value, target, args);
        } finally {
          recordIfSlow(sql, startedAt);
        }
      };
    },
  });
}

const rawPrepare = sqlite.prepare.bind(sqlite) as unknown as RawPrepare;
(sqlite as { prepare: RawPrepare }).prepare = (sql, ...params) =>
  instrumentStatement(rawPrepare(sql, ...params), sql);

const rawExec = sqlite.exec.bind(sqlite);
(sqlite as { exec: (sql: string) => unknown }).exec = (sql: string) => {
  const startedAt = performance.now();
  try {
    return rawExec(sql);
  } finally {
    recordIfSlow(sql, startedAt);
  }
};

// Create base tables
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sub TEXT UNIQUE NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'knight' CHECK (role IN ('knight','visitor','service')),
    avatar_url TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT NOT NULL PRIMARY KEY,
    sess JSON NOT NULL,
    expire TEXT NOT NULL
  );
`);

// Add username column if it doesn't exist (migration for existing databases)
if (!columnExists("users", "username")) {
  sqlite.exec("ALTER TABLE users ADD COLUMN username TEXT NOT NULL DEFAULT ''");
  logger.info("Added username column to users table");
}

// Add role column if it doesn't exist (migration for existing databases).
// Existing users backfill as 'knight' so current participants keep participating.
if (!columnExists("users", "role")) {
  sqlite.exec(
    "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'knight' CHECK (role IN ('knight','visitor','service'))",
  );
  logger.info("Added role column to users table (backfilled existing users as knight)");
}

// Widen the role CHECK on pre-existing databases created before the 'service'
// role existed. SQLite cannot ALTER a CHECK constraint, so rebuild the table
// preserving all rows when the stored schema still excludes 'service'.
function usersRoleCheckNeedsWidening(): boolean {
  const row = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get() as { sql: string } | undefined;
  const sql = row?.sql ?? "";
  if (!sql.includes("role")) return false;
  return !sql.includes("'service'");
}

if (columnExists("users", "role") && usersRoleCheckNeedsWidening()) {
  logger.info("Widening users.role CHECK constraint to include 'service'");
  sqlite.exec("PRAGMA foreign_keys = OFF");
  try {
    sqlite.exec("BEGIN");
    sqlite.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sub TEXT UNIQUE NOT NULL,
        email TEXT NOT NULL,
        display_name TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'knight' CHECK (role IN ('knight','visitor','service')),
        avatar_url TEXT,
        created_at INTEGER NOT NULL
      );
    `);
    sqlite.exec(`
      INSERT INTO users_new (id, sub, email, display_name, username, role, avatar_url, created_at)
      SELECT id, sub, email, display_name, username, role, avatar_url, created_at FROM users;
    `);
    sqlite.exec("DROP TABLE users;");
    sqlite.exec("ALTER TABLE users_new RENAME TO users;");
    sqlite.exec("COMMIT");
  } catch (err) {
    try {
      sqlite.exec("ROLLBACK");
    } catch {
      // ignore rollback errors; original table is untouched on failure
    }
    throw err;
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
  logger.info("Widened users.role CHECK constraint to include 'service'");
}

// Check if old TEXT column schema exists and migrate
function columnExists(table: string, column: string): boolean {
  const rows = sqlite.pragma(`table_info(${table})`) as Array<{ cid: number; name: string }>;
  return rows.some((r) => r.name === column);
}

function createTableIfNotExists(ddl: string) {
  sqlite.exec(ddl);
}

// brick_state: create with new schema, migrate if old columns exist
createTableIfNotExists(`
  CREATE TABLE IF NOT EXISTS brick_state (
    color TEXT PRIMARY KEY NOT NULL,
    holder_id INTEGER REFERENCES users(id),
    updated_at INTEGER NOT NULL
  );
`);

if (columnExists("brick_state", "holder")) {
  sqlite.exec(`
    INSERT OR IGNORE INTO users (sub, email, display_name, avatar_url, created_at)
    SELECT DISTINCT holder, holder, holder, NULL, unixepoch() * 1000
    FROM brick_state
    WHERE holder IS NOT NULL;

    INSERT OR IGNORE INTO users (sub, email, display_name, avatar_url, created_at)
    SELECT DISTINCT from_holder, from_holder, from_holder, NULL, unixepoch() * 1000
    FROM transfer_history
    WHERE from_holder IS NOT NULL;

    INSERT OR IGNORE INTO users (sub, email, display_name, avatar_url, created_at)
    SELECT DISTINCT to_holder, to_holder, to_holder, NULL, unixepoch() * 1000
    FROM transfer_history
    WHERE to_holder IS NOT NULL;
  `);

  const rows = sqlite.prepare("SELECT color, holder FROM brick_state").all() as Array<{
    color: string;
    holder: string;
  }>;
  for (const r of rows) {
    const user = sqlite.prepare("SELECT id FROM users WHERE display_name = ?").get(r.holder) as {
      id: number;
    };
    sqlite.prepare("UPDATE brick_state SET holder_id = ? WHERE color = ?").run(user.id, r.color);
  }

  logger.info("Migrated brick_state.holder → holder_id");
}

// transfer_history: create with new schema, migrate if old columns exist
createTableIfNotExists(`
  CREATE TABLE IF NOT EXISTS transfer_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    color TEXT NOT NULL,
    from_id INTEGER REFERENCES users(id),
    to_id INTEGER REFERENCES users(id),
    transferred_by_id INTEGER REFERENCES users(id),
    transferred_at INTEGER NOT NULL
  );
`);

if (columnExists("transfer_history", "from_holder")) {
  const transfers = sqlite
    .prepare("SELECT id, from_holder, to_holder FROM transfer_history")
    .all() as Array<{ id: number; from_holder: string; to_holder: string }>;
  for (const t of transfers) {
    const fromUser = sqlite
      .prepare("SELECT id FROM users WHERE display_name = ?")
      .get(t.from_holder) as { id: number } | undefined;
    const toUser = sqlite
      .prepare("SELECT id FROM users WHERE display_name = ?")
      .get(t.to_holder) as { id: number } | undefined;
    if (fromUser && toUser) {
      sqlite
        .prepare(
          "UPDATE transfer_history SET from_id = ?, to_id = ?, transferred_by_id = ? WHERE id = ?",
        )
        .run(fromUser.id, toUser.id, fromUser.id, t.id);
    }
  }
  logger.info("Migrated transfer_history from_holder/to_holder → from_id/to_id");
}

// Drop legacy TEXT columns if they still exist (after data migration)
const keepColumns = ["color", "holder_id", "updated_at"];
if (columnExists("brick_state", "holder")) {
  const existing = (sqlite.pragma("table_info(brick_state)") as Array<{ name: string }>).map(
    (c) => c.name,
  );
  const toKeep = existing.filter((c) => keepColumns.includes(c));
  const remaining = ["color", "holder_id", "updated_at"];

  // SQLite doesn't support DROP COLUMN in older versions, but better-sqlite3
  // targets modern SQLite which does. Use ALTER TABLE DROP COLUMN.
  for (const col of existing) {
    if (!remaining.includes(col)) {
      try {
        sqlite.exec(`ALTER TABLE brick_state DROP COLUMN "${col}"`);
      } catch {
        // column doesn't exist or can't be dropped, ignore
      }
    }
  }
  logger.info("Dropped legacy TEXT columns from brick_state");
}

const keepTransferColumns = [
  "id",
  "color",
  "from_id",
  "to_id",
  "transferred_by_id",
  "transferred_at",
];
if (columnExists("transfer_history", "from_holder")) {
  const existing = (sqlite.pragma("table_info(transfer_history)") as Array<{ name: string }>).map(
    (c) => c.name,
  );
  for (const col of existing) {
    if (!keepTransferColumns.includes(col)) {
      try {
        sqlite.exec(`ALTER TABLE transfer_history DROP COLUMN "${col}"`);
      } catch {
        // ignore
      }
    }
  }
  logger.info("Dropped legacy TEXT columns from transfer_history");
}

// Create story and image tables
createTableIfNotExists(`
  CREATE TABLE IF NOT EXISTS transfer_story (
    transfer_id INTEGER PRIMARY KEY REFERENCES transfer_history(id),
    description TEXT NOT NULL,
    edited_by INTEGER REFERENCES users(id),
    edited_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

createTableIfNotExists(`
  CREATE TABLE IF NOT EXISTS transfer_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transfer_id INTEGER REFERENCES transfer_history(id),
    filename TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    uploaded_by INTEGER REFERENCES users(id),
    uploaded_at INTEGER NOT NULL
  );
`);

createTableIfNotExists(`
  CREATE TABLE IF NOT EXISTS site_stats (
    key TEXT PRIMARY KEY NOT NULL,
    value INTEGER NOT NULL
  );
`);

createTableIfNotExists(`
  CREATE TABLE IF NOT EXISTS transfer_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transfer_id INTEGER NOT NULL REFERENCES transfer_history(id),
    author_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    blotted_at INTEGER
  );
`);

createTableIfNotExists(`
  CREATE TABLE IF NOT EXISTS transfer_comment_huzzahs (
    comment_id INTEGER NOT NULL REFERENCES transfer_comments(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    UNIQUE(comment_id, user_id)
  );
`);

const GENESIS_MS = Date.UTC(2026, 6, 1);
export { GENESIS_MS };

const GENESIS_STORIES: Record<string, string> = {
  red: "En l'an de grâce MMXXVI, le premier jour de juillet, le Brick d'Honneur fut forgé et confié à son premier détenteur.",
  blue: "En l'an de grâce MMXXVI, le premier jour de juillet, le Brick de la Honte fut maudit et posé entre les mains de son premier porteur.",
};

export function ensureGenesisRow(
  color: "red" | "blue",
  toId: number,
  transferredAt: number = GENESIS_MS,
): void {
  const existing = sqlite
    .prepare("SELECT id FROM transfer_history WHERE color = ? AND from_id IS NULL")
    .get(color);
  if (existing) return;

  const result = sqlite
    .prepare(
      "INSERT INTO transfer_history (color, from_id, to_id, transferred_by_id, transferred_at) VALUES (?, NULL, ?, ?, ?)",
    )
    .run(color, toId, toId, transferredAt);
  const transferId = Number(result.lastInsertRowid);

  sqlite
    .prepare(
      "INSERT INTO transfer_story (transfer_id, description, edited_by, edited_at, created_at) VALUES (?, ?, NULL, ?, ?)",
    )
    .run(transferId, GENESIS_STORIES[color] ?? "", GENESIS_MS, GENESIS_MS);
}

const GENESIS_COLORS = ["red", "blue"] as const;
for (const color of GENESIS_COLORS) {
  const existing = sqlite
    .prepare("SELECT id FROM transfer_history WHERE color = ? AND from_id IS NULL")
    .get(color);
  if (existing) continue;

  const earliest = sqlite
    .prepare(
      "SELECT from_id, transferred_at FROM transfer_history WHERE color = ? AND from_id IS NOT NULL ORDER BY transferred_at ASC, id ASC LIMIT 1",
    )
    .get(color) as { from_id: number; transferred_at: number } | undefined;

  if (earliest) {
    ensureGenesisRow(
      color,
      earliest.from_id,
      earliest.transferred_at < GENESIS_MS ? earliest.transferred_at : GENESIS_MS,
    );
    logger.info(`Backfilled genesis row for ${color} brick`);
    continue;
  }

  const state = sqlite.prepare("SELECT holder_id FROM brick_state WHERE color = ?").get(color) as
    { holder_id: number | null } | undefined;
  if (state?.holder_id) {
    ensureGenesisRow(color, state.holder_id);
    logger.info(`Backfilled genesis row for ${color} brick (holder fallback)`);
  }
}

export default sqlite;
