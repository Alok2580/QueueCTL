const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { dataDir, init } = require('./db');
const repo = require('./jobRepo');
const { getNumber } = require('./config');

const db = init();
const pidDir = path.join(dataDir, 'pids');

function ensurePidDir() {
  if (!fs.existsSync(pidDir)) {
    fs.mkdirSync(pidDir, { recursive: true });
  }
}

function pidFile(pid) {
  return path.join(pidDir, `${pid}.pid`);
}

function stopFile(pid) {
  return path.join(pidDir, `${pid}.stop`);
}

function nowIso() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function registerWorker(concurrency) {
  const workerId = `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare('INSERT INTO workers (id, pid, started_at, heartbeat_at, status, concurrency) VALUES (?, ?, ?, ?, ?, ?)')
    .run(workerId, process.pid, nowIso(), nowIso(), 'running', concurrency);
  return workerId;
}

function heartbeat(workerId, status = 'running') {
  db.prepare('UPDATE workers SET heartbeat_at=?, status=? WHERE id=?').run(nowIso(), status, workerId);
}

async function runCommand(job, timeoutDefaultMs) {
  const timeoutMs = Number(job.timeout_ms) || timeoutDefaultMs || 0;
  return new Promise((resolve) => {
    const options = { windowsHide: true, shell: true, maxBuffer: 10 * 1024 * 1024 };
    if (timeoutMs > 0) options.timeout = timeoutMs;
    exec(job.command, options, (err, stdout, stderr) => {
      const output = `${stdout || ''}${stderr || ''}`;
      if (err) {
        const code = typeof err.code === 'number' ? err.code : (err.signal ? -1 : 1);
        resolve({ success: false, exit_code: code, output, error: err.message || String(err) });
      } else {
        resolve({ success: true, exit_code: 0, output });
      }
    });
  });
}

async function workerLoop(loopId, ctx) {
  while (true) {
    if (ctx.checkStop()) break;
    let job;
    try {
      job = repo.claimNextJob(ctx.workerId);
    } catch (error) {
      console.error('Claim error:', error.message);
      await sleep(ctx.pollMs);
      continue;
    }

    if (!job) {
      if (ctx.checkStop()) break;
      await sleep(ctx.pollMs);
      heartbeat(ctx.workerId);
      continue;
    }

    try {
      const result = await runCommand(job, ctx.timeoutDefaultMs);
      if (result.success) {
        repo.completeJob(job.id, { exit_code: result.exit_code, output: result.output });
      } else {
        repo.failJob(job.id, {
          attempts: job.attempts,
          max_retries: job.max_retries,
          backoff_base: ctx.backoffBase,
          error: result.error,
          exit_code: result.exit_code,
        });
      }
    } catch (error) {
      console.error('Job execution error:', error.message);
      repo.failJob(job.id, {
        attempts: job.attempts,
        max_retries: job.max_retries,
        backoff_base: ctx.backoffBase,
        error: error.message,
        exit_code: 1,
      });
    }

    heartbeat(ctx.workerId);
  }
}

async function run(count = 1, options = {}) {
  if (!Number.isFinite(count) || count <= 0) count = 1;
  ensurePidDir();
  const pollMs = getNumber(['poll-interval-ms', 'poll_interval_ms'], 1000);
  const backoffBase = getNumber(['backoff-base', 'backoff_base'], 2);
  const timeoutDefaultMs = getNumber(['job-timeout-ms', 'job_timeout_ms'], 0);
  const envDuration = Number(process.env.QUEUE_WORKER_DURATION_MS);
  const durationMs = Number.isFinite(options.durationMs) ? options.durationMs : (Number.isFinite(envDuration) && envDuration > 0 ? envDuration : null);

  const workerId = registerWorker(count);
  const info = { pid: process.pid, workerId, startedAt: nowIso(), concurrency: count };
  fs.writeFileSync(pidFile(process.pid), JSON.stringify(info), 'utf8');
  try { fs.unlinkSync(stopFile(process.pid)); } catch {}

  const cleanupFiles = () => {
    try { fs.unlinkSync(pidFile(process.pid)); } catch {}
    try { fs.unlinkSync(stopFile(process.pid)); } catch {}
  };
  process.on('exit', cleanupFiles);
  process.on('uncaughtException', (err) => {
    console.error('Worker crashed with uncaught exception:', err);
    cleanupFiles();
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('Worker unhandled rejection:', reason);
  });

  const stopping = { stopping: false };
  function requestStop(reason) {
    if (stopping.stopping) return;
    console.log(`Worker ${process.pid} received ${reason}, finishing in-flight jobs...`);
    stopping.stopping = true;
    heartbeat(workerId, 'stopping');
  }

  const stopFlagPath = stopFile(process.pid);
  const checkStop = () => {
    if (stopping.stopping) return true;
    if (fs.existsSync(stopFlagPath)) {
      requestStop('STOP_FILE');
      return true;
    }
    return false;
  };

  process.on('SIGINT', () => requestStop('SIGINT'));
  process.on('SIGTERM', () => requestStop('SIGTERM'));
  if (durationMs) {
    setTimeout(() => requestStop('AUTO_DURATION'), durationMs).unref();
  }

  const loops = [];
  for (let i = 0; i < count; i++) {
    loops.push(workerLoop(i, { workerId, pollMs, backoffBase, timeoutDefaultMs, stopping, checkStop }));
  }

  await Promise.allSettled(loops);
  heartbeat(workerId, 'stopped');
  db.prepare('UPDATE workers SET status=? WHERE id=?').run('stopped', workerId);
  cleanupFiles();
}

function parseArgs() {
  const args = { count: 1, durationMs: null };
  for (let i = 0; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === '--count' && process.argv[i + 1]) {
      const parsed = Number(process.argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) args.count = parsed;
    }
    if (arg === '--duration-ms' && process.argv[i + 1]) {
      const parsed = Number(process.argv[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) args.durationMs = parsed;
    }
  }
  if (!Number.isFinite(args.count) || args.count <= 0) {
    const envVal = Number(process.env.QUEUE_WORKER_COUNT);
    if (Number.isFinite(envVal) && envVal > 0) args.count = envVal;
    else args.count = 1;
  }
  if (!Number.isFinite(args.durationMs) || args.durationMs <= 0) {
    const envDuration = Number(process.env.QUEUE_WORKER_DURATION_MS);
    if (Number.isFinite(envDuration) && envDuration > 0) args.durationMs = envDuration;
    else args.durationMs = null;
  }
  return args;
}

if (require.main === module) {
  const parsed = parseArgs();
  run(parsed.count, { durationMs: parsed.durationMs });
}

module.exports = { run };

