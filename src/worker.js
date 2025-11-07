const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { dataDir, init } = require('./db');
const repo = require('./jobRepo');

const runnerPath = path.join(__dirname, 'workerRunner.js');
const pidDir = path.join(dataDir, 'pids');

function stopFile(pid) {
  return path.join(pidDir, `${pid}.stop`);
}

function ensurePidDir() {
  if (!fs.existsSync(pidDir)) {
    fs.mkdirSync(pidDir, { recursive: true });
  }
}

function pidFile(pid) {
  return path.join(pidDir, `${pid}.pid`);
}

function listPidInfos() {
  ensurePidDir();
  const entries = [];
  for (const file of fs.readdirSync(pidDir)) {
    if (!file.endsWith('.pid')) continue;
    const full = path.join(pidDir, file);
    try {
      const data = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (typeof data.pid === 'number') entries.push({ ...data, file: full });
    } catch {
      fs.unlink(full, () => {});
    }
  }
  return entries;
}

function durationToMs(durationSeconds) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
  return Math.round(durationSeconds * 1000);
}

function start({ count = 1, detach = true, duration = null } = {}) {
  if (!Number.isFinite(count) || count <= 0) {
    count = 1;
  }

  const durationMs = durationToMs(duration);

  if (!detach) {
    const runner = require('./workerRunner');
    return runner.run(count, { durationMs });
  }

  ensurePidDir();
  const args = [runnerPath, '--count', String(count)];
  if (durationMs) {
    args.push('--duration-ms', String(durationMs));
  }
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, QUEUE_WORKER_COUNT: String(count), QUEUE_WORKER_DURATION_MS: durationMs ? String(durationMs) : '' },
  });
  child.unref();
  console.log(`Started worker process ${child.pid} (threads=${count})`);
}

function stop(targetPid = null) {
  const infos = listPidInfos();
  if (infos.length === 0) {
    console.log('No running worker found.');
    return;
  }
  const pidList = targetPid ? infos.filter(i => i.pid === Number(targetPid)) : infos;
  if (pidList.length === 0) {
    console.log('Specified worker not found.');
    return;
  }
  for (const info of pidList) {
    try {
      try { fs.writeFileSync(stopFile(info.pid), new Date().toISOString()); } catch {}
      const signal = process.platform === 'win32' ? 'SIGINT' : 'SIGTERM';
      process.kill(info.pid, signal);
      console.log(`Sent ${signal} to worker process`, info.pid);
    } catch (e) {
      console.log('Failed to stop worker', info.pid, e.message);
    } finally {
      if (info.file) {
        try { fs.unlinkSync(info.file); } catch {}
      }
    }
  }
}

function status() {
  const counts = repo.getCounts();
  const db = init();
  const now = Date.now();
  const workerRows = db.prepare('SELECT * FROM workers ORDER BY started_at DESC').all();
  const active = workerRows.filter(w => (now - Date.parse(w.heartbeat_at || w.started_at)) < 15000 && w.status === 'running');
  const processes = listPidInfos();
  return { counts, workers: { total: workerRows.length, active: active.length, list: workerRows }, processes };
}

module.exports = { start, stop, status };
