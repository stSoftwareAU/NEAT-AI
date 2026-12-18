## Summary

Discovery (`DiscoveryRunner.discoverDir`), the Intelligent Design squash scan
(`scanForSquashImprovements`) and the `evolveRL` episode pool
(`EpisodeWorkerPool.create`) no longer fall back to direct (in-process)
execution when a worker fails its init handshake. The retry-then-drop rule that
#4321 added to the replay pool now lives in one shared helper,
`startWorkerSlots` (`src/workers/WorkerSlots.ts`), and all four pools call it. A
failed slot is terminated and retried once on a fresh worker thread. If the
retry fails too, the slot is dropped. `WorkerInitFailedError` is thrown when no
slot starts. Closes #4322.

## Spec

### Intent and Rationale

- A direct fallback runs scoring on the evolve main thread, which froze it for
  minutes on large creatures (#4281). It also keeps a second, long-lived path
  beside the worker path, which principle 7 of `docs/ENGINEERING_PRINCIPLES.md`
  forbids.
- The rule was moved out of `setupWorkerPool` into `startWorkerSlots` rather
  than copied into three more files. One owner means the four pools cannot drift
  apart.

### Essential Design Decisions

- A pool that prefers direct execution keeps it: a single-worker discovery pool
  (`workerCount === 1`), the single-worker replay pool, and an episode pool
  built with `direct: true`. These have no worker thread to retry on, so
  `startWorkerSlots` terminates any started workers and rethrows the raw init
  error unchanged. This is the `threads: 1` behaviour the issue said runs direct
  on purpose.
- The squash scan always prefers workers (`preferDirect: false`). A
  caller-supplied `createWorker` is now also used for the retry; before, a
  failure with a custom factory was rethrown at once.
- A dropped slot shrinks the pool. Callers that sized work by the requested
  count now use the number of started workers: `workers.length` in
  `DiscoveryRunner` (the candidate filter and the start-up log) and in
  `ImproveSquash` (`maxPending` and the round-robin index).
  `EpisodeWorkerPool.size` reports the started slots.
- The `evolveDir` pool (`initEvolveWorkers`) is not one of the four. It does not
  call `startWorkerSlots` and does not retry: it retires a failed slot on the
  first failure and throws `WorkerInitFailedError` when no slot starts.
  `docs/troubleshooting/WASM.md` names the four pools that retry and says so.
- `WorkerInitFailedError` reaches the callers (`evolveRL` in
  `src/creature/CreatureTraining.ts`, `discoveryDir`, and direct callers of the
  scan) without being caught, so a pool that cannot start fails loudly instead
  of running on the main thread.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@b8f178ce2b18 — since
  2026-12-17T22:28:34Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. The one overlapping
  commit (a90b5c0160a7, #4321) is the PR this issue was split from. It changed
  only the replay pool, and this branch keeps its behaviour by moving that code
  into `startWorkerSlots`.
- The handover note says this work was started by an earlier run. That run was
  stopped by the Claude subscription usage limit, not by a blocker. This run
  checked its two code commits and kept them unchanged.

## Evidence

Backend-only change; no UI files touched.

```mermaid
flowchart TD
    A[slot i: createWorker preferDirect] -->|ready| K[keep slot]
    A -->|init fails, preferDirect| R[terminate started workers, rethrow raw error]
    A -->|init fails| B[terminate, retry createWorker false]
    B -->|ready| K
    B -->|fails again| D[drop slot, warn]
    K --> N{more slots?}
    D --> N
    N -->|yes| A
    N -->|no| E{any slot started?}
    E -->|yes| P[return started workers]
    E -->|no| W[throw WorkerInitFailedError]
```

## Test Plan

New tests (all pass on the head):

- `test/workers/WorkerSlots.ts`: a failed first handshake is retried on a worker
  thread; a slot that fails twice is dropped; `preferDirect` rethrows the raw
  error and terminates workers already started; no started slot throws
  `WorkerInitFailedError` with the last init error in it; the error has no
  consequence clause when none is given; a handle without `waitUntilReady` is
  accepted; zero slots is a `RangeError`.
- `test/discovery/DiscoveryRunnerWorkerInit.ts`: a failed slot is retried on a
  worker thread and never direct; a slot whose retry also fails is dropped; no
  started worker throws `WorkerInitFailedError`; a one-thread pool builds a
  direct worker and rethrows the raw error (control).
- `test/intelligentDesign/ImproveSquashWorkerInit.ts`: a failed slot is retried
  on a fresh worker and scores; a slot whose retry fails is dropped and the
  surviving worker is used; no worker starting throws `WorkerInitFailedError`.
- `test/creature/EpisodeWorkerPoolWorkerInit_test.ts`: real workers that cannot
  load the adapter throw `WorkerInitFailedError`; real workers start and run
  episodes (control).

Red/green: I copied the three call-site test files into a checkout of the
unfixed base (6698f56b) and ran them there. The 7 fault tests failed and the 2
controls passed. On the head all 9 pass. `test/workers/WorkerSlots.ts` tests the
new helper, so it has no base run.

Existing regression tests: `test/discovery/ReplayWorkerPoolSetup.ts` covers the
#4321 replay behaviour that now runs through `startWorkerSlots`. Run together
with the four new test files above, the five files give 26 passed and 0 failed.
No existing test was edited.

Wider run: I ran all 51 test files that name `DiscoveryRunner`,
`setupWorkerPool`, `scanForSquashImprovements`, `EpisodeWorkerPool`, `evolveRL`
or `WorkerInitFailedError`. Result: 276 passed, 19 failed, 2 ignored. All 19
failures are in four `evolveDir` files (`EvolveCleanupOnThrow_test.ts`,
`EvolveFailureNamesInFlightTasks_test.ts`,
`EvolveRestoresCallerSnapshot_test.ts`, `EvolveWatchdogWiring_test.ts`), and
those four files fail the same 19 tests on the unchanged base. The cause is
`RustTrainDirError: … libneat_ai_backpropagation … was not found`: the library
is not built on this host.

Quality gate: `./quality.sh --skip-tests` passed (format, lint, bash syntax,
type check, WASM sync). The full `./quality.sh` stopped before its test stage
with `❌ Native rust_scorer is required (quality.sh default) but was not found.`

<!-- vibe-quality-gate-skipped reason="full ./quality.sh test stage could not run: no rust_scorer binary or libneat_ai_backpropagation library on this host; --skip-tests stages passed and targeted tests ran" -->

## Not done

- The full test suite was not run under `./quality.sh`, because this host has no
  `rust_scorer` binary. CI and the worker's own gate run it.
- No real worker thread was made to time out under main-thread load. Retry and
  drop are tested with injected failing factories, and with real episode workers
  that cannot load their adapter.
