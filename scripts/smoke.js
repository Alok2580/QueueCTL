const { spawnSync, spawn } = require('child_process');

function runQueue(args) {
  const res = spawnSync(process.execPath, ['bin/queuectl', ...args], { stdio: 'inherit' });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`Command queuectl ${args.join(' ')} failed with code ${res.status}`);
}

function startWorkerFor(durationSeconds = 2) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['bin/queuectl', 'worker', 'start', '--count', '1', '--foreground', '--duration', String(durationSeconds)], { stdio: 'inherit' });
    child.on('exit', (code) => {
      if (code && code !== 0) {
        reject(new Error(`Worker exited with code ${code}`));
      } else {
        resolve();
      }
    });
    child.on('error', reject);
  });
}

(async () => {
  const echoCmd = process.platform === 'win32' ? 'cmd /c echo smoke-ok' : "sh -c 'echo smoke-ok'";
  const failCmd = process.platform === 'win32' ? 'cmd /c exit 2' : "sh -c 'exit 2'";

  runQueue(['enqueue', '--command', echoCmd, '--max-retries', '1']);
  runQueue(['enqueue', '--command', failCmd, '--max-retries', '1']);
  await startWorkerFor(2);
  runQueue(['status']);
  runQueue(['list']);
  runQueue(['dlq', 'list']);
})().catch(err => {
  console.error('Smoke test failed:', err.message);
  process.exitCode = 1;
});
