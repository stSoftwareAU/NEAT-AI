## Summary

Discovery replay no longer falls back to running its scoring on the evolve main
thread when a replay worker fails to start. Each field log of a long untracked
breeding freeze on this issue's creatures follows the line
`[DiscoveryReplayRunner] Worker init failed; falling back to direct execution`.
That fallback ran replay scoring in an in-process `MockWorker`, so it froze the
main thread while breeding waited. `setupWorkerPool`
(`src/discovery/ReplayHelpers.ts`) now handles a failed slot in a pool of two or
more workers this way:

- it retries the slot once on a fresh worker thread;
- if the retry also fails, it drops the slot;
- if no slot starts at all, it throws `WorkerInitFailedError`.

Part of #4281.

## Spec

### Intent and Rationale

- The replay handshake times out because the parent's own event loop was blocked
  (`parentStallMs=348483` in the field line), not because the worker is broken.
  By the time the 60 s timeout fires, that stall is over, so one fresh worker
  usually starts.
- Running the replay on the main thread turned one stall into the next: the
  9.1.27 log shows the fallback warning, then a 202 s `untracked` stall that
  began in `fine-tune` and ended in `breeding`, with `breeding=203702ms` but
  `mainThreadOverlap=759ms`.

### Essential Design Decisions

- A slot whose retry also fails is dropped rather than run direct. A smaller
  pool still works, because `evaluateAll` spreads tasks over `workers.length`.
  This matches how `initEvolveWorkers` (`src/creature/EvolveWorkerPool.ts`)
  retires slots.
- If no slot starts, `setupWorkerPool` throws the existing typed
  `WorkerInitFailedError`. `DiscoveryReplayQueue` catches it and logs
  `Replay failed`, so evolution carries on without that replay.
- A single-worker pool (`workerCount === 1`) still runs direct, as before.
  `threads: 1` asks for one thread, and changing that is outside this fix.
- The same fallback in `DiscoveryRunner`, `ImproveSquash` and
  `EpisodeWorkerPool` is left alone. The field logs name only the replay runner.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@e33e1a63ac9d — since
  2026-12-15T03:06:17Z (issue opened) — 5 overlapping, 0 cited by an owner, 1
  delivered by this issue — INCOMPLETE: `Mac-Ultra-M2-portfolio.log` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked. Classification: **partially superseded**. #4287, #4290, #4293 and
  #4318 (merged; release v9.1.34) already deliver the stall-line naming and the
  cheaper `fix()`/seed finalise. This PR covers the independent remainder.
- The `Mac-Ultra-M2-portfolio.log` check the worker could not make was done here
  with `gh api`. The newest commit touching it in stSoftwareAU/GRQ-logs is
  `00f002ed` (2026-12-15T09:07Z), and no GRQ-logs commit is newer than the
  v9.1.34 release (2026-12-17T20:23Z). No closing log exists yet.
- The fallback-then-stall pattern appears in three field logs: the 9.1.3 log
  quoted in the issue (`handshakeMs=60000 parentStallMs=39105`), the 2026-11-06
  log already in `docs/TIMEOUTS.md`, and `GRQ-11-nigel.log` at GRQ-logs
  `4181545c` (9.1.27, overwritten since).

## Evidence

Backend-only change; no UI files touched.

```mermaid
sequenceDiagram
    participant M as Evolve main thread
    participant P as setupWorkerPool
    participant W as Replay worker
    M->>P: replay scheduled (pool of 2+)
    P->>W: waitUntilReady()
    W-->>P: handshake timeout (parent was stalled)
    Note over P: before: createWorker(true) → replay scoring on M
    P->>W: terminate, then a fresh worker thread
    alt retry starts
        W-->>P: ready → slot kept
    else retry fails
        P-->>P: slot dropped (warning names the error)
    end
    P-->>M: pool, or WorkerInitFailedError when empty
```

## Reproduction

- **symptom** — the main thread froze for minutes in the breeding phase on
  ≥10k-neuron creatures, right after
  `[DiscoveryReplayRunner] Worker init failed; falling back to direct execution`
  (a 202 s `untracked` stall on 9.1.27).
- **status** — `partial` — reason: the regression test drives `setupWorkerPool`
  with a scripted worker factory. With only the `createWorker` seam added and
  the old fallback kept, cases a, b and c failed (`3 failed`); after the fix all
  5 passed. The minutes-long main-thread freeze itself was not reproduced,
  because that needs a stalled parent and a real replay over a field dataset.
- **regression test** —
  `test/discovery/ReplayWorkerPoolSetup.ts::setupWorkerPool: failed worker is retried on a fresh non-direct worker`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The main-thread stall line names the active operation (e.g.
  `activeOperation=repair-compile …`), as the breach line already does.
  Regression test: a stall reported through `createHeartbeatBeat` with an
  operation set includes that operation. — evidence:
  `src/NEAT/EventLoopWatchdog.ts` and `test/NEAT/EventLoopWatchdog_test.ts`
  (#4287), breeding wait labels in `test/NEAT/EvolveBreedingPhaseMarks_test.ts`
  (#4318) — reviewer: met
- **met** — Per-step timings for one mutation and one breeding on a synthetic
  creature of ~10.6k neurons and ~64k synapses (clone, operator, UUID hash,
  export, `fix()`, compile probe), recorded on this issue, so the slow step is
  measured rather than guessed. — evidence:
  `bench/GenerationStepsLargeCreature.ts`, with the timing tables in the issue
  comments — reviewer: met
- **partial** — The slow step is made cheaper, split, or moved off the main
  thread. Add a benchmark or bounded test at that creature size. — evidence:
  `src/discovery/ReplayHelpers.ts` (replay scoring kept off the main thread),
  `test/discovery/ReplayWorkerPoolSetup.ts`; earlier `fix()` work in #4287/#4290
  — reviewer: partial — reason: the replay fallback is fixed but only
  unit-tested with a scripted factory, not at creature size, and the field
  `crossover-repair` cost (15–26 s) is not yet cheaper
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release where generation 0 on ≥10k-neuron creatures completes with
  no `main loop stalled` line of 10 s or more. — reviewer: missing — reason:
  external: the portfolio@Mac-Ultra-M2 sampler must run a release that includes
  this PR and push its log to stSoftwareAU/GRQ-logs; then
  `gh api "repos/stSoftwareAU/GRQ-logs/contents/Mac-Ultra-M2-portfolio.log?ref=Develop" -H "Accept: application/vnd.github.raw" | grep "main loop stalled"`
  must show no line of 10 s or more in generation 0
- **unrequested** — a slot whose retry also fails is dropped, and an empty pool
  throws `WorkerInitFailedError` — reviewer: unrequested — reason: this is how
  the fix avoids running on the main thread, and it follows the slot-retiring
  precedent in `initEvolveWorkers`

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — AGENTS.md "Use typed errors from `src/errors/`": the empty
  pool threw a plain `Error` — evidence: `src/discovery/ReplayHelpers.ts:240` —
  reason: fixed in this diff (now throws `WorkerInitFailedError`)
- **clean** — logging through `getLogger()` with no new `console.*`, the direct
  fallback removed rather than shadowed (principle 7), tests use no timing APIs,
  no `Deno.env` mutation and no source grep, no workflows touched,
  `setupWorkerPool` is not public API, Australian English, CHANGELOG entry under
  Fixed. No rule in AGENTS.md or `docs/ENGINEERING_PRINCIPLES.md` is marked
  review-only (the repository has no `CODING-STANDARDS.md`). No existing test
  changed.

## Test Plan

- Added `test/discovery/ReplayWorkerPoolSetup.ts` (5 tests):
  - a. a failed worker is retried on a fresh non-direct worker;
  - b. a slot is dropped when the retry also fails;
  - c. an empty pool throws `WorkerInitFailedError` with the original cause text
    and slot counts;
  - d. control: a single worker still runs direct;
  - e. control: a fully healthy pool is non-direct.

  With only the seam added and the old fallback kept, cases a, b and c failed.
  After the fix all 5 pass.
- Regression check: `test/discovery/DiscoveryReplayRunner.ts` passed (4 of 4).
- Full gate:
  `NEAT_AI_RUST_SCORER_BINARY_PATH=… NEAT_AI_BACKPROP_LIB_PATH=… ./quality.sh --skip-discovery`
  on the final code head ended with
  `ok | 9834 passed (2 steps) | 0 failed | 45 ignored (24m13s)`.
- Not run: discovery checks (`--skip-discovery`; the NEAT-AI-Discovery library
  is not built on this host, and this change does not touch it). The field
  freeze has not been re-measured on a stalled host.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
