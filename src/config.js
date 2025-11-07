const { init } = require('./db');

const db = init();

function get(key, defaultValue = null) {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key);
  if (!row) return defaultValue;
  try {
    return JSON.parse(row.value);
  } catch {
    return row.value;
  }
}

function set(key, value) {
  const val = typeof value === 'string' ? value : JSON.stringify(value);
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, val);
}

function getFirst(keys, defaultValue = null) {
  const arr = Array.isArray(keys) ? keys : [keys];
  for (const k of arr) {
    const v = get(k);
    if (v != null) return v;
  }
  return defaultValue;
}

function getNumber(keys, defaultValue) {
  const v = getFirst(keys);
  if (v == null) return defaultValue;
  const n = Number(v);
  return Number.isFinite(n) ? n : defaultValue;
}

// Defaults (use hyphenated keys primarily)
function ensureDefaults() {
  if (get('max-retries') == null) set('max-retries', 3);
  if (get('backoff-base') == null) set('backoff-base', 2);
  if (get('poll-interval-ms') == null) set('poll-interval-ms', 1000);
  if (get('job-timeout-ms') == null) set('job-timeout-ms', 0);
}

ensureDefaults();

module.exports = { get, set, getNumber, getFirst };
