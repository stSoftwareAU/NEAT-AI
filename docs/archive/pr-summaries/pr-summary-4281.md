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

`bench/ReplayWorkerPoolLargeCreature.ts` measures the change at the issue's
creature size (13,192 neurons, 63,857 synapses). For each run it records the
longest main-thread block while one replay scoring runs over a 2,000-record
dataset:

| Path                                      | Longest main-thread block |
| ----------------------------------------- | ------------------------- |
| direct, as the old fallback built it      | 339–438 ms                |
| retried worker thread after a failed slot | 35–53 ms                  |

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
- A worker that cannot be constructed (`new Worker` throwing synchronously) is
  handled like one that fails its handshake: the slot is retried once, then
  dropped. Construction sits inside the same error boundary as the handshake, so
  workers already started stay in the returned pool and are not leaked.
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
  with `gh api`. The newest commit touching it in the field-log repository is
  `00f002ed` (2026-12-15T09:07Z), and no field-log commit is newer than the
  v9.1.34 release (2026-12-17T20:23Z). No closing log exists yet.
- The fallback-then-stall pattern appears in three field logs: the 9.1.3 log
  quoted in the issue (`handshakeMs=60000 parentStallMs=39105`), the 2026-11-06
  log already in `docs/TIMEOUTS.md`, and a `-nigel` field log at the field-log
  repository, commit `4181545c` (9.1.27, overwritten since).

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
- **status** — `partial` — reason: the regression tests drive `setupWorkerPool`
  with a scripted worker factory and score replay work through the returned
  pool. With only the `createWorker` seam added and the old fallback kept, the
  earlier version of these tests failed three cases; the rewritten file (10
  tests) passes on the fixed code. At creature size,
  `bench/ReplayWorkerPoolLargeCreature.ts` shows the direct path blocking the
  main thread for 339–438 ms per scoring run, against 35–53 ms on the retried
  worker thread. The minutes-long main-thread freeze itself was not reproduced,
  because that needs a stalled parent and a real replay over a field dataset.
- **regression test** —
  `test/discovery/ReplayWorkerPoolSetup.ts::setupWorkerPool: a worker that fails its handshake is replaced and the full pool evaluates`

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
  `test/discovery/ReplayWorkerPoolSetup.ts`, and
  `bench/ReplayWorkerPoolLargeCreature.ts` at 13,192 neurons / 63,857 synapses
  (longest main-thread block 339–438 ms direct, 35–53 ms on the retried worker);
  earlier `fix()` work in #4287/#4290 — reviewer: partial — reason: the field
  `crossover-repair` cost (15–26 s) is not cut, and the 200–244 s `untracked`
  breeding stalls are inferred to be the direct fallback rather than measured
  (the field warning shows `parentStallMs=39105`, so a stall came before the
  init failure); the bench shows about 0.35 s of blocking per scoring run, set
  against a 200 s field stall
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release where generation 0 on ≥10k-neuron creatures completes with
  no `main loop stalled` line of 10 s or more. — reviewer: missing — reason:
  external: the portfolio@Mac-Ultra-M2 sampler must run a release that includes
  this PR and push its log to the field-log repository (re-checked: the newest
  commit touching `Mac-Ultra-M2-portfolio.log` is still `00f002ed`,
  2026-12-15T09:07Z); then fetching the raw `Mac-Ultra-M2-portfolio.log` from
  the field-log repository's `Develop` branch with `gh api` and filtering it
  with `grep "main loop stalled"` must show no line of 10 s or more in
  generation 0
- **unrequested** — a slot whose retry also fails is dropped, and an empty pool
  throws `WorkerInitFailedError` — reviewer: unrequested — reason: this is how
  the fix avoids running on the main thread, and it follows the slot-retiring
  precedent in `initEvolveWorkers`

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — AGENTS.md "Use typed errors from `src/errors/`": the empty
  pool threw a plain `Error` — evidence: `src/discovery/ReplayHelpers.ts:240` —
  reason: fixed in this diff (now throws `WorkerInitFailedError`)
- **violation** — documentation accuracy (Boy Scout Rule): the
  `WorkerInitFailedError` class doc named only `initEvolveWorkers` as its source
  — evidence: `src/errors/WorkerInitFailedError.ts:2` — reason: fixed in this
  diff (the doc now also names the discovery replay `setupWorkerPool`)
- **violation** — principle 7 by analogy (no long-lived dual path), advisory:
  `DiscoveryRunner`, `ImproveSquash` and `EpisodeWorkerPool` still fall back to
  direct execution when a worker fails to start — evidence:
  `src/discovery/DiscoveryRunner.ts:209`,
  `src/intelligentDesign/ImproveSquash.ts:362`,
  `src/creature/EpisodeWorkerPool.ts:133` — reason: pre-existing, in unchanged
  context this diff does not touch; split out as a follow-up issue that the
  babysitter files and links on this PR (the field logs name only the replay
  runner, see Essential Design Decisions)
- **clean** — logging through `getLogger()` with no new `console.*`, the direct
  fallback removed rather than shadowed (principle 7), tests use no timing APIs,
  no `Deno.env` mutation and no source grep, no workflows touched,
  `setupWorkerPool` is not public API, Australian English, CHANGELOG entry under
  Fixed. No rule in AGENTS.md or `docs/ENGINEERING_PRINCIPLES.md` is marked
  review-only (the repository has no `CODING-STANDARDS.md`). No existing test
  changed.

## Test Plan

- Rewrote `test/discovery/ReplayWorkerPoolSetup.ts` (10 tests) to assert
  outcomes only. A scripted worker source stands in for a worker that times out
  its handshake or throws while being constructed; healthy stand-ins answer an
  evaluation with a fixed error. Each success case then submits four replay
  tasks to the returned pool through `evaluateAll` and asserts all four come
  back scored, so a pool that cannot evaluate fails the test. The cases:
  - a failed handshake is replaced and the full pool of two evaluates;
  - a slot whose retry also fails is dropped and the reduced pool evaluates;
  - a retry that throws while being constructed, after an earlier healthy slot,
    drops that slot and keeps the healthy pool (review finding: the retry
    construction used to sit outside the error boundary);
  - a slot that throws on its first construction is retried and the full pool
    evaluates;
  - every handshake failing, and no worker being constructible, each reject with
    `WorkerInitFailedError`, the original cause text and slot counts;
  - a single-worker pool evaluates, and a failing single worker rethrows its own
    error;
  - a healthy pool of three evaluates;
  - real worker threads recover from a failed slot (`WorkerHandler` over a
    generated dataset) and score a replay through `evaluateAll`. The
    off-main-thread claim stays in `bench/ReplayWorkerPoolLargeCreature.ts`,
    because timing is not allowed in unit tests. The earlier version asserted
    the `direct` argument and fake termination flags; those assertions are gone.
    Their covering behaviour is the evaluation outcome above plus the bench.
- Regression check: `test/discovery/DiscoveryReplayRunner.ts` passed (4 of 4).
- Added `bench/ReplayWorkerPoolLargeCreature.ts`. Run with
  `deno bench -A bench/ReplayWorkerPoolLargeCreature.ts`; one run gave, per
  scoring run, a longest main-thread block of 339–438 ms direct and 35–53 ms on
  the retried worker thread. A second run, by the spec reviewer, gave 343–414 ms
  and 34–42 ms.
- After the review fix:
  `deno test -A test/discovery/ReplayWorkerPoolSetup.ts test/discovery/DiscoveryReplayRunner.ts`
  gave `ok | 14 passed | 0 failed`. `deno fmt`, `deno lint` and `deno check` are
  clean on the new bench.
- `deno fmt`, `deno lint` and `deno check` are clean on the changed source, test
  and bench. The full `./quality.sh --skip-discovery` gate was last run before
  the review fix (`ok | 9834 passed (2 steps) | 0 failed | 45 ignored`); after
  it, only `src/discovery/ReplayHelpers.ts` and its test changed, and CI runs
  the full gate on the pushed head.
- Not run: discovery checks (`--skip-discovery`; the NEAT-AI-Discovery library
  is not built on this host, and this change does not touch it). The field
  freeze has not been re-measured on a stalled host.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
