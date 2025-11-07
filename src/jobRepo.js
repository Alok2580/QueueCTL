const { init } = require('./db');
const cfg = require('./config');
const crypto = require('crypto');

const db = init();

function nowIso() {
  return new Date().toISOString();
}

function addJob(input) {
  const id = input.id || crypto.randomUUID();
  const created_at = input.created_at || nowIso();
  const updated_at = created_at;
  const state = input.state || 'pending';
  const attempts = input.attempts || 0;
  const defaultRetries = cfg.getNumber(['max-retries', 'max_retries'], 3);
  const max_retries = input.max_retries ?? defaultRetries;
  const run_at = input.run_at || null;
  const priority = input.priority || 0;
  const defaultTimeout = cfg.getNumber(['job-timeout-ms', 'job_timeout_ms'], 0);
  const timeout_ms = input.timeout_ms ?? defaultTimeout;
  const command = input.command;
  if (!command || typeof command !== 'string') {
    throw new Error('Job must include a string "command"');
  }

  db.prepare(`
    INSERT INTO jobs (id, command, state, attempts, max_retries, created_at, updated_at, run_at, priority, timeout_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, command, state, attempts, max_retries, created_at, updated_at, run_at, priority, timeout_ms);

  return getJob(id);
}

function listJobs({ state, limit = 50 } = {}) {
  if (state) {
    return db.prepare('SELECT * FROM jobs WHERE state = ? ORDER BY created_at DESC LIMIT ?').all(state, limit);
  }
  return db.prepare('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit);
}

function getCounts() {
  const rows = db.prepare('SELECT state, COUNT(*) as count FROM jobs GROUP BY state').all();
  const out = { pending: 0, processing: 0, completed: 0, failed: 0, dead: 0 };
  rows.forEach(r => { out[r.state] = r.count; });
  return out;
}

function getJob(id) {
  return db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
}

function claimNextJob(workerId) {
  const now = nowIso();
  const tx = db.transaction(() => {
    const row = db.prepare(`
      SELECT id FROM jobs
      WHERE state IN ('pending', 'failed')
        AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
        AND (run_at IS NULL OR run_at <= ?)
      ORDER BY priority DESC, created_at ASC
      LIMIT 1
    `).get(now, now);
    if (!row) return null;
    const res = db.prepare(`
      UPDATE jobs
        SET state='processing', attempts=attempts+1, updated_at=?, worker_id=?
      WHERE id=? AND state IN ('pending','failed')
    `).run(now, workerId, row.id);
    if (res.changes !== 1) return null;
    return getJob(row.id);
  });
  return tx();
}

function completeJob(id, { exit_code = 0, output = '' } = {}) {
  db.prepare(`
    UPDATE jobs
      SET state='completed', updated_at=?, exit_code=?, output=?, worker_id=NULL, next_attempt_at=NULL
    WHERE id=?
  `).run(nowIso(), exit_code, output, id);
}

function failJob(id, { attempts, max_retries, backoff_base, error, exit_code }) {
  const updated_at = nowIso();
  const row = getJob(id);
  const currentAttempts = row ? row.attempts : attempts;
  const currentMax = row ? row.max_retries : max_retries;
  const base = backoff_base || 2;

  if (currentAttempts >= currentMax) {
    db.prepare(`
      UPDATE jobs
        SET state='dead', updated_at=?, last_error=?, exit_code=?, worker_id=NULL
      WHERE id=?
    `).run(updated_at, String(error || ''), exit_code ?? null, id);
    return { movedToDLQ: true };
  }

  const delaySec = Math.pow(base, currentAttempts);
  const next = new Date(Date.now() + delaySec * 1000).toISOString();
  db.prepare(`
    UPDATE jobs
      SET state='failed', updated_at=?, next_attempt_at=?, last_error=?, exit_code=?, worker_id=NULL
    WHERE id=?
  `).run(updated_at, next, String(error || ''), exit_code ?? null, id);
  return { movedToDLQ: false, next_attempt_at: next };
}

function retryFromDLQ(id) {
  const row = getJob(id);
  if (!row) throw new Error('Job not found');
  if (row.state !== 'dead') throw new Error('Job is not in DLQ');
  db.prepare(`
    UPDATE jobs
      SET state='pending', attempts=0, next_attempt_at=NULL, updated_at=?, worker_id=NULL, last_error=NULL, exit_code=NULL
    WHERE id=?
  `).run(nowIso(), id);
  return getJob(id);
}

module.exports = {
  addJob,
  listJobs,
  getCounts,
  getJob,
  claimNextJob,
  completeJob,
  failJob,
  retryFromDLQ,
};

