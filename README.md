# queuectl

`queuectl` is a CLI-based background job queue with durable storage, multi-process workers, exponential backoff retries, and a dead letter queue.

## Demo


```
Demo link: https://drive.google.com/file/d/1MrgeypDUwuN1pHGUEF8Um-uL8Tu8QE2C/view?usp=sharing
```


## Feature Highlights

- Persistent storage via SQLite (WAL) so jobs survive restarts
- Atomic job claiming, priority ordering, delayed jobs (`run_at`), and per-job timeouts
- Worker manager with background (detached) or foreground execution, graceful shutdown, and PID tracking
- Automatic retries with configurable exponential backoff and DLQ management
- Config subsystem (`queuectl config ...`) for runtime tuning of retries, backoff base, poll interval, and timeouts
- Comprehensive CLI commands with help text plus a smoke test script (`npm test`)

## Getting Started

1. Install dependencies:
   ```
   npm install
   ```
2. (Optional) Link the CLI globally during development:
   ```
   npm link
   ```
   After linking you can call `queuectl ...` from anywhere; otherwise run via `npx queuectl ...` or `node bin/queuectl ...`.

The first run creates `data/queue.db` automatically (ignored via `.gitignore`).

## CLI Usage Cheat Sheet

### Enqueue jobs

```
queuectl enqueue '{"command":"echo Hello"}'
queuectl enqueue --command "cmd /c echo hi" --max-retries 5 --priority 10 --run-at 2025-11-05T10:00:00Z --timeout-ms 5000
```

Required fields are `command` and (optionally) `id`. Everything else defaults based on config (`max-retries`, `backoff-base`, `job-timeout-ms`).

### Worker management

```
# Start a detached worker process with 3 concurrent loops
queuectl worker start --count 3

# Run a foreground worker (handy for debugging; ctrl+c to stop)
queuectl worker start --count 1 --foreground

# Auto-stop worker after 5 seconds (great for demos/tests)
queuectl worker start --count 1 --foreground --duration 5

# Stop all workers or a specific PID
queuectl worker stop
queuectl worker stop --pid 12345
```

Detached workers drop PID metadata in `data/pids/*.pid` so they can be stopped later.

### Monitoring & DLQ

```
queuectl status          # job counts + worker/process summary
queuectl list --state pending
queuectl dlq list
queuectl dlq retry <jobId>
```

`queuectl status` shows DB worker heartbeats and currently registered OS worker processes.

### Job document

Every job stored in SQLite includes (JSON example):

```
{
  "id": "unique-job-id",
  "command": "echo 'Hello World'",
  "state": "pending",
  "attempts": 0,
  "max_retries": 3,
  "priority": 0,
  "run_at": null,
  "timeout_ms": 0,
  "created_at": "2025-11-04T10:30:00Z",
  "updated_at": "2025-11-04T10:30:00Z"
}
```

Additional fields such as `next_attempt_at`, `worker_id`, `exit_code`, `output`, and `last_error` track execution history.

### Configuration

```
queuectl config get max-retries
queuectl config set max-retries 5
queuectl config set backoff-base 3
queuectl config set job-timeout-ms 10000
```

Hyphenated keys are the canonical names; legacy underscore names remain readable for compatibility.

## Architecture Overview

1. **Storage** - SQLite located at `data/queue.db`, opened with WAL + NORMAL sync for durability with solid performance. Schema includes `jobs`, `workers`, and `config` tables. Schema migrations add new columns idempotently at startup.
2. **Repository layer (`src/jobRepo.js`)** - Encapsulates all SQL (enqueue, list, state transitions, DLQ retry) and enforces invariants such as atomic claiming, state changes, and exponential backoff scheduling (`next_attempt_at`).
3. **Worker runtime (`src/workerRunner.js`)** - Runs N async loops in a single process. Each loop claims a job, executes the OS command via `child_process.exec`, and records success/failure. Signals (`SIGINT`/`SIGTERM`) trigger graceful shutdown (finish in-flight job, flush heartbeat, mark worker stopped, remove PID file).
4. **Worker manager (`src/worker.js`)** - User-facing process spawner. Starts detached `node` processes that run the runner, tracks PID files, and provides `worker stop` and `status` functionality.
5. **CLI (`src/cli.js`)** - Built with Commander; exposes enqueue, worker, status, list, DLQ, and config commands. JSON or flag-based enqueue is supported.
6. **Config (`src/config.js`)** - Simple key/value table with defaults for `max-retries`, `backoff-base`, `poll-interval-ms`, and `job-timeout-ms`. Values are parsed as JSON when possible, otherwise preserved as strings.

### Job lifecycle

`pending` -> worker claim -> `processing` ->
- success => `completed`
- failure => `failed` with `next_attempt_at` computed via `delay = base^attempts`
- if attempts exceed `max_retries` => `dead` (DLQ)

The `run_at` timestamp prevents jobs from being claimed before their scheduled time. Priority ordering is descending so higher priority jobs run first.

## Assumptions & Trade-offs

- SQLite suits this CLI scope (single binary, no extra services) while still supporting multiple concurrent worker processes safely.
- Workers are intentionally lightweight: no sandboxing of commands beyond what the OS provides. It is assumed the operator controls the queue and commands.
- Output buffering is capped at 10 MB per job to avoid runaway memory usage.
- Configuration is global (not per-queue) and persisted in the same DB for simplicity.


## Testing & Verification

- Automated smoke test: `npm test`
  - Enqueues a success and a failure job
  - Runs a foreground worker briefly (terminated via signal)
  - Prints status, list, and DLQ summaries
- Manual scenarios to try:
  1. Enqueue long-running job (`--command "cmd /c timeout 5"` or `sleep 5`) and observe multiple workers processing concurrently.
  2. Enqueue invalid command to see retries with exponential backoff (`status` will show `failed` counts climbing, then `dead`).
  3. Use `--run-at` to schedule a job in the future and confirm it remains pending until the scheduled time.
  4. Change `queuectl config set backoff-base 4` and observe delay growth.

## Repository Layout

- `src/db.js` - SQLite initialization and migration helpers
- `src/config.js` - Config helper functions
- `src/jobRepo.js` - Job persistence logic
- `src/worker.js` - Worker process manager (spawn/stop/status)
- `src/workerRunner.js` - Actual worker loops and job execution
- `src/cli.js` - CLI wiring via Commander
- `scripts/smoke.js` - Smoke test invoked via `npm test`

