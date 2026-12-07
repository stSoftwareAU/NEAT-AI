## Summary

Await Discovery lifecycle GPU probes so a shared worker can deliver training
that has already finalised. Track native calls by request and call ID, and
attribute watchdog failures to an observed synchronous discovery call instead of
describing an in-window finalisation as a training overrun. Part of #4216.

## Spec

### Intent and Rationale

- A synchronous lifecycle probe can park the isolate between training
  finalisation and response delivery. Offloading that wait also protects a
  single-worker pool, without sending training elsewhere or repeating it.
- `WorkerHandlerBase.trainingTimeoutReason` owns attribution; `Neat` consults it
  before cancelling and quarantining an unanswered training request.

### Essential Design Decisions

- `isRustGpuAvailable`, `getGpuBackendInfo` and `getRustGpuBackend` now return
  promises. Their callers must await them. The synchronous library-enablement
  gate checks loading without initiating a GPU probe.
- Async-local request scopes and separate native call tokens preserve
  overlapping operations. Settled requests ignore late execution reports and
  responses.
- The core library lease spans the awaited probe, result reading and freeing.
  Native admission closure remains synchronous; existing input-buffer retention,
  bounded drain and termination safeguards remain in place. Other synchronous
  Discovery symbols are traced and can still require cancellation if blocked.
- Direct handlers receive execution reports through a separate optional channel;
  raw `MockWorker` response events retain their contract. The executor
  instruction “Do not delegate” prevented independent reviewer dispatch; no
  independent reviewer verdicts are claimed below.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@188f03abe1c5 — since
  2026-12-05T21:05:45Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE: `Deno.exit` is named without a directory
  and is not a file at the root of Develop, so it was not checked;
  `GRQ-16-grq.log` is named without a directory and is not a file at the root of
  Develop, so it was not checked; `WorkerProcessor.train` is named without a
  directory and is not a file at the root of Develop, so it was not checked;
  `cpu_only_hosts.txt` is named without a directory and is not a file at the
  root of Develop, so it was not checked; `libneat_ai_backpropagation.so` is
  named without a directory and is not a file at the root of Develop, so it was
  not checked. **Classification: actionable.**
- Completed the remaining source-path checks through the GitHub API, including
  the `Deno.exit` implementations, `WorkerProcessor.ts` and the native backprop
  adapter. No root `INTENT.md` exists. The log, host configuration and native
  binary are external artefacts. PR #4224 changes seeded breeding, which is
  preserved and covered by its existing direct and isolated worker tests.
- The controlled native blocker reproduced the fault against unfixed Develop
  before production edits. The historical 7.1.48 release and the exact symbol
  parked on GRQ-16 were not replayed or identified from the old log.
- The initial quality preflight lacked `rust_scorer`. Built and installed the
  validation binary from NEAT-AI-scorer commit
  `00734b0403a1104efbd5225bd0e1c11e3e6b96d1`, outside this checkout.

## Evidence

Backend-only change. The existing native-training harness now uses a controlled
POSIX C ABI blocker, explicit native-entry/finalisation handshakes and bounded
child execution. It exercises the real trainer, worker message loop, parent
handler and `Neat.abandonStuckTrainingTasks`.

The native probe's ID input and owned-string/freeing contract were checked in
[Discovery's lifecycle FFI](https://github.com/stSoftwareAU/NEAT-AI-Discovery/blob/352b58cd37afb6108b5e8f6c3b537c76449e8f00/src/ffi/lifecycle.rs)
and its
[subprocess probe implementation](https://github.com/stSoftwareAU/NEAT-AI-Discovery/blob/352b58cd37afb6108b5e8f6c3b537c76449e8f00/src/ffi_internal/gpu.rs).

```mermaid
flowchart LR
    R[Worker request] --> S[Request-scoped native entry]
    S --> P[Await lifecycle probe on native thread]
    P --> T[Worker can post finalised training]
    S --> B[Synchronous native call still executing]
    B --> W[Watchdog names discovery and symbol]
    W --> C[Bounded cancellation and teardown]
```

Issue references verified in this run:

- #4216: Worker hosting a discovery goes silent and swallows a training result
  that finalised 72 s before its deadline; the watchdog blames the training
  task, quarantines the worker and a native thread pins teardown (7.1.48,
  GPU-less grq@GRQ-16).
- #4139: Stop a stuck discovery analysis pinning the process after evolveDir
  returns (Part of #4126).

## Reproduction

- **symptom** — the reported `phase=finalised timedOut=no msFromDeadline=-71983`
  was followed by `passed its per-task deadline without returning a result`.
- **status** — `partial` — the controlled native case failed against unfixed
  Develop with an undelivered finalised result and the false training-overrun
  reason, then passed after conversion; reason: the original GRQ native symbol,
  driver environment and historical 7.1.48 release were not replayed.
- **regression test** —
  `test/architecture/training/NativeTrainingWorkerResults.ts::shared worker delivers in-window finalised training while a native discovery probe is parked`.

## Acceptance Criteria

These are implementation assessments; independent Spec review was not run
because delegation was explicitly prohibited.

- **met** — Identify the native call `worker-5` was parked in (add entry/exit
  tracing for every `nonblocking: false` discovery symbol, or record the
  worker's last FFI symbol in the quarantine message). — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryNativeTrace.ts`
  wraps the core, lifecycle and memory symbol handles; parent reports include
  worker, request, discovery label, call ID, symbol and entry/exit. This
  satisfies the tracing alternative, without claiming the historical symbol is
  known.
- **met** — Either make that call non-blocking (as #4139 did for
  `analyze_parallel`), or stop dispatching training to a worker with a discovery
  in flight while any other healthy worker exists. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts`
  offloads the reproduced `check_gpu_available_in_lifecycle` call; the shared
  worker delivery regression passes while that native call remains parked.
- **met** — When a worker goes silent, the quarantine names the task that was
  **actually running** (the discovery), not the oldest overdue training task. A
  training task whose `[training-phase] finalised` was seen inside its window
  must not be reported as having `passed its per-task deadline`. — evidence:
  `test/workers/WorkerExecutionAttribution.ts::watchdog attributes a blocked discovery symbol and preserves finalised training provenance`
  and the native shared-worker attribution case.
- **partial** — Regression test: a worker with a discovery whose stub FFI call
  blocks the isolate, plus a training task on the same worker that finalises
  inside its window. Assert that the training result is either delivered, or the
  training task is re-dispatched to another worker, and that the diagnostic
  names the discovery as the blocker. This test fails on 7.1.48. — evidence:
  both shared-worker cases in
  `test/architecture/training/NativeTrainingWorkerResults.ts`; reason: observed
  red/green on unfixed Develop, but did not execute historical 7.1.48.
- **missing** — Closing evidence: a GRQ log from a GPU-less Linux host (GRQ-16
  or similar) on a release with the fix, showing a discovery and training on the
  same worker without a quarantine. Inspection alone doesn't count. — reason: no
  released-fix GRQ host log exists in this run's evidence; local native fixtures
  do not satisfy this criterion.

## Standards Review

Independent Standards review was not run: the executor explicitly instructed “Do
not delegate”. Self-review checked native ownership and teardown admission,
request-scoped attribution, stale/late reports, raw mock response compatibility,
Australian English, unchanged existing assertions and production consumers of
new members. No independent-review provenance marker is asserted.

## Test Plan

- Added three native integration cases in
  `test/architecture/training/NativeTrainingWorkerResults.ts`: shared-worker
  delivery, synchronous-discovery attribution, and real direct-handler execution
  reporting. The delivery case also checks deferred library close, result
  freeing, native in-flight accounting and refusal after teardown.
- Added `test/workers/WorkerExecutionAttribution.ts`: finalised, queued,
  running, native-returned and unconfirmed training; overlapping asynchronous
  contexts; exited calls; stale reports and late responses.
- Existing tests changed only to await the asynchronous GPU query APIs:
  `test/ErrorGuidedStructuralEvolution/AnalyzeParallelGpuGuard.ts`,
  `test/ErrorGuidedStructuralEvolution/RustDiscoveryCrossPlatformGpu.ts`,
  `test/architecture/DiscoveryGpuOffProcess.ts`,
  `test/architecture/DiscoveryTeardownLatch.ts`,
  `test/discovery/GpuBackendDetection.ts` and `test/docs/GpuAccelerationDoc.ts`.
  Their assertion values and skip conditions retain their previous meaning; no
  existing behaviour assertions were removed.
- Focused native, attribution and raw mock regression run: **32 passed**. The
  earlier full run exposed three raw mock response failures; they were fixed by
  separating direct telemetry from response events, without editing those
  existing tests.
- Existing WorkerPool/quarantine, cancellation, finish-up, discovery teardown
  and seeded-breeding regressions passed. The final full gate also passed
  `test/creature/NeuronUuidStability.ts` and
  `test/creature/SemanticVersionStability.ts`.
- `DENO_JOBS=2 QUALITY_TRACE_LEAKS=0 ./quality.sh < /dev/null`: **passed —
  10,795 tests, 0 failed, 55 ignored**, including formatting, linting, shell
  syntax, type checks and pinned WASM verification. Optional real Discovery
  library verification was skipped because that library is absent.
- Attribution has one owner, `WorkerHandlerBase.trainingTimeoutReason`, called
  from `Neat.cancelTrainingWork`; no declared twinned attribution rule was
  found. Execution messages received over the worker message channel are
  validated. Test subprocesses use argument arrays and owned temporary
  directories; no production filesystem/HTTP surface or third-party dependency
  was added.

## Deno regression avoided

Uses Deno tooling and its built-in `node:async_hooks` implementation; no Node
package or test runner was introduced.

## Merge verification

CI and independent code review remain pending. Historical-release replay and
released GPU-less GRQ host evidence remain unverified; #4216 stays open.
