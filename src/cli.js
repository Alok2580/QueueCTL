const { Command } = require('commander');
const repo = require('./jobRepo');
const worker = require('./worker');
const config = require('./config');

const program = new Command();
program
  .name('queuectl')
  .description('CLI background job queue with workers, retries, backoff, and DLQ')
  .version('1.0.0');

program
  .command('enqueue')
  .description('Add a new job to the queue')
  .argument('[json]', 'JSON string for the job')
  .option('--id <id>', 'Job id')
  .option('--command <cmd>', 'Command to run')
  .option('--max-retries <n>', 'Maximum retries', v => Number(v))
  .option('--priority <n>', 'Priority (higher first)', v => Number(v))
  .option('--run-at <iso>', 'Run at ISO timestamp (schedule)')
  .option('--timeout-ms <n>', 'Per job timeout in ms', v => Number(v))
  .action((json, opts) => {
    let payload = {};
    if (json) {
      try { payload = JSON.parse(json); } catch (e) { console.error('Invalid JSON:', e.message); process.exit(1); }
    }
    if (opts.id) payload.id = opts.id;
    if (opts.command) payload.command = opts.command;
    if (opts.maxRetries != null) payload.max_retries = opts.maxRetries;
    if (opts.priority != null) payload.priority = opts.priority;
    if (opts.runAt != null) payload.run_at = opts.runAt;
    if (opts.timeoutMs != null) payload.timeout_ms = opts.timeoutMs;

    if (!payload.command) {
      console.error('Missing --command or JSON.command');
      process.exit(1);
    }
    const job = repo.addJob(payload);
    console.log('Enqueued job:', job.id);
  });

const workerCmd = program.command('worker').description('Manage workers');

workerCmd
  .command('start')
  .description('Start one or more workers in this process')
  .option('--count <n>', 'Number of concurrent workers', v => Number(v), 1)
  .option('--foreground', 'Run workers in foreground (does not detach)', false)
  .option('--duration <seconds>', 'Auto-stop after N seconds (useful for demos/tests)', v => Number(v))
  .action(async (opts) => {
    await worker.start({ count: opts.count, detach: !opts.foreground, duration: opts.duration });
  });

workerCmd
  .command('stop')
  .description('Stop running workers gracefully')
  .option('--pid <pid>', 'Stop a specific worker process id')
  .action((opts) => worker.stop(opts.pid));

program
  .command('status')
  .description('Show summary of all job states & active workers')
  .action(() => {
    const s = worker.status();
    console.log('Jobs:');
    Object.entries(s.counts).forEach(([k, v]) => console.log(`  ${k}: ${v}`));
    console.log('Workers:');
    console.log(`  active DB entries: ${s.workers.active}`);
    console.log(`  total DB entries: ${s.workers.total}`);
    if (s.processes.length) {
      console.log('Worker processes:');
      s.processes.forEach(p => console.log(`  pid=${p.pid} worker_id=${p.workerId} concurrency=${p.concurrency}`));
    } else {
      console.log('Worker processes: none');
    }
  });

program
  .command('list')
  .description('List jobs by state')
  .option('--state <state>', 'Filter by state')
  .option('--limit <n>', 'Limit', v => Number(v), 50)
  .action((opts) => {
    const rows = repo.listJobs({ state: opts.state, limit: opts.limit });
    rows.forEach(r => {
      console.log(`${r.id}  [${r.state}]  attempts=${r.attempts}/${r.max_retries}  cmd=${r.command}`);
    });
    if (rows.length === 0) console.log('(no jobs)');
  });

const dlq = program.command('dlq').description('Dead Letter Queue operations');
dlq
  .command('list')
  .description('List DLQ jobs')
  .action(() => {
    const rows = repo.listJobs({ state: 'dead', limit: 100 });
    rows.forEach(r => console.log(`${r.id}  [dead]  attempts=${r.attempts}  last_error=${r.last_error || ''}`));
    if (rows.length === 0) console.log('(no dlq jobs)');
  });

dlq
  .command('retry')
  .description('Retry a DLQ job')
  .argument('<id>', 'Job id')
  .action((id) => {
    try {
      const j = repo.retryFromDLQ(id);
      console.log('Moved job back to pending:', j.id);
    } catch (e) {
      console.error(e.message);
      process.exit(1);
    }
  });

const cfg = program.command('config').description('Manage configuration');
cfg
  .command('get')
  .argument('<key>', 'Config key')
  .action((key) => {
    console.log(config.get(key));
  });

cfg
  .command('set')
  .argument('<key>', 'Config key')
  .argument('<value>', 'Value (string or JSON)')
  .action((key, value) => {
    let v = value;
    try { v = JSON.parse(value); } catch {}
    config.set(key, v);
    console.log('OK');
  });

program.parse(process.argv);
