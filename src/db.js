const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const rootDir = path.resolve(__dirname, '..');
const dataDir = path.join(rootDir, 'data');
const dbPath = path.join(dataDir, 'queue.db');

function ensureDataDir() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
}

function init() {
  ensureDataDir();
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      command TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 3,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      run_at TEXT,
      next_attempt_at TEXT,
      last_error TEXT,
      exit_code INTEGER,
      output TEXT,
      priority INTEGER NOT NULL DEFAULT 0,
      worker_id TEXT,
      timeout_ms INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workers (
      id TEXT PRIMARY KEY,
      pid INTEGER,
      started_at TEXT,
      heartbeat_at TEXT,
      status TEXT,
      concurrency INTEGER
    );
  `);

  const ensureColumn = (table, column, typeExpression) => {
    const existing = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!existing.some(col => col.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${typeExpression}`);
    }
  };

  ensureColumn('jobs', 'timeout_ms', 'INTEGER DEFAULT 0');
  ensureColumn('jobs', 'output', 'TEXT');
  ensureColumn('jobs', 'worker_id', 'TEXT');
  ensureColumn('jobs', 'priority', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('workers', 'concurrency', 'INTEGER');

  return db;
}

module.exports = {
  init,
  dbPath,
  dataDir,
};
