## Summary

Deliver finalised training while Discovery waits in native GPU probing, ranking,
record reading, recording or Parquet merging. Keep new training off a discovery
worker whenever another healthy worker exists, and attribute an isolate stall to
its observed Discovery symbol. Part of #4216: released-host closing evidence is
still missing.

## Spec

### Intent and Rationale

A synchronous Discovery call can park the worker isolate between training
finalisation and response delivery. Awaiting the heavy native operations keeps
that delivery path responsive even in a single-worker pool. Discovery-aware
placement also protects training from the remaining synchronous controls when
another healthy worker exists.

### Essential Design Decisions

- The lifecycle GPU probe and all four data operations (`record_discovery`,
  `rank_focus_neurons`, `read_discovery_records_ffi` and
  `merge_discovery_parquet`) run on native threads. Their TypeScript APIs and
  consumers now await completion. GPU query APIs also return promises; library
  enablement alone does not probe a GPU.
- Native admission, input-buffer ownership and the shared library lease span the
  awaited call, result decoding and freeing. Cleanup retains coordinator
  resources through asynchronous data operations and their continuations.
  Existing bounded worker drain and termination safeguards remain in place.
- Parent-side discovery reservations start before dispatch or telemetry and
  remain until a response arrives, including after cancellation. Training avoids
  these workers across both pools while any other healthy worker exists. Idle
  fast workers are borrowed only when allowed and free of discovery; otherwise
  training waits and remains eligible to be scheduled later.
- Async-local request scopes and native call IDs preserve overlapping
  operations. `WorkerHandlerBase.trainingTimeoutReason` owns watchdog
  attribution. An in-window finalisation is described as undelivered when a
  remaining synchronous call prevents its response, rather than as a training
  overrun. Settled requests ignore late execution reports and responses.
- A discovery cancelled while unanswered keeps its label and active native calls
  in handler diagnostics, independent of its pending promise and alongside its
  placement reservation. Later native entry and exit reports update those
  diagnostics without reviving the cancelled request, the watchdog includes
  their active synchronous calls, and the response clears them.
- Direct handlers receive execution reports separately from raw `MockWorker`
  response events, preserving their response contract.

### Limits of the evidence

The exact historical native symbol parked on GRQ-16 remains unknown. The tracing
alternative identifies future stalls, and the tests reproduce the mechanism
using controlled native blockers. No fixed release has been exercised in an
authentic GPU-less GRQ host log available to this run.

## Evidence

Backend-only change. The controlled POSIX C ABI fixture uses explicit
native-entry and training-finalisation handshakes with bounded child execution.
It exercises the real trainer, worker message loop, parent handler and
`Neat.abandonStuckTrainingTasks`. For each of the five heavy native calls, the
training result and metrics arrive while discovery is still parked; its entry
trace names the discovery and symbol, and the worker remains healthy without a
quarantine. The fixtures also cover deferred library close, result freeing,
native in-flight accounting and refusal after teardown.

```mermaid
flowchart LR
    D[Discovery queued] --> R[Reserve worker in parent]
    R --> P[Prefer another healthy worker for new training]
    D --> N[Await heavy native call off isolate]
    N --> T[Shared worker posts finalised training]
    S[Remaining synchronous call stalls] --> A[Watchdog names discovery and symbol]
    A --> Q[Bounded cancellation and teardown]
```

## Reproduction

- **symptom** — a training task reported `phase=finalised timedOut=no` inside
  its deadline, but its result was not delivered while discovery blocked the
  isolate; the watchdog blamed training and quarantined its worker.
- **status** — `met` for the controlled regression. The stronger ranking
  delivery assertion first failed at the original branch head. The Spec reviewer
  then ran the final five shared-worker cases against unchanged `v7.1.48`
  production at `8e4faab9beeca0700a2c5e1f306fd8b571447253`, overlaying tests
  only: **0 passed, 5 failed** at the missing-delivery assertion after confirmed
  in-window finalisation. The same five cases pass with this fix.
- **historical replay command** —
  `deno test -A --no-lock --filter 'shared worker' test/architecture/training/NativeTrainingWorkerResults.ts < /dev/null`.
  These failures reached the behaviour assertion without import or type errors.
- **scope** — this reproduces the failure mechanism on 7.1.48; it does not
  identify the original GRQ driver stall or supply released-host evidence.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Identify the native call `worker-5` was parked in (add entry/exit
  tracing for every `nonblocking: false` discovery symbol, or record the
  worker's last FFI symbol in the quarantine message). — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryNativeTrace.ts`
  wraps core, lifecycle and memory handles; request-scoped diagnostics name the
  discovery, worker, call and symbol. This satisfies the tracing alternative;
  the historical symbol is not claimed as known. — reviewer: met
- **met** — Either make that call non-blocking (as #4139 did for
  `analyze_parallel`), or stop dispatching training to a worker with a discovery
  in flight while any other healthy worker exists. — evidence:
  `test/multithreading/DiscoveryTrainingPlacement.ts` covers shared and
  partitioned pools, busy alternatives, borrowing policy, cancelled discovery
  reservations and retry after deferred dispatch. Heavy native data calls are
  also non-blocking. — reviewer: met
- **met** — When a worker goes silent, the quarantine names the task that was
  **actually running** (the discovery), not the oldest overdue training task. A
  training task whose `[training-phase] finalised` was seen inside its window
  must not be reported as having `passed its per-task deadline`. — evidence:
  `test/workers/WorkerExecutionAttribution.ts::watchdog attributes a blocked discovery symbol and preserves finalised training provenance`
  plus queued, running, native-returned, stale and overlapping-report cases. —
  reviewer: met
- **met** — Regression test: a worker with a discovery whose stub FFI call
  blocks the isolate, plus a training task on the same worker that finalises
  inside its window. Assert that the training result is either delivered, or the
  training task is re-dispatched to another worker, and that the diagnostic
  names the discovery as the blocker. This test fails on 7.1.48. — evidence:
  five shared-worker cases in
  `test/architecture/training/NativeTrainingWorkerResults.ts` assert delivery,
  discovery/symbol diagnostics and no quarantine while native work stays parked;
  all five pass at head and failed against unchanged 7.1.48 production. —
  reviewer: met
- **missing** — Closing evidence: a GRQ log from a GPU-less Linux host (GRQ-16
  or similar) on a release with the fix, showing a discovery and training on the
  same worker without a quarantine. Inspection alone doesn't count. — reviewer:
  missing — reason: no authentic released-fix GRQ host log is available in this
  run; local native fixtures do not satisfy this criterion.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — Independent reviewer checked the complete diff against `AGENTS.md`
  and `docs/ENGINEERING_PRINCIPLES.md`; this repository has no
  `CODING-STANDARDS.md`. Native input/library/result ownership, teardown
  admission and drain, asynchronous callers, discovery reservations and
  cross-pool borrowing comply. Behavioural tests use Deno tooling, production
  logging uses `Logger`, Australian English and UUID/version/wire invariants are
  preserved, and no dependency or shadow implementation was added.
- **clean** — Review found and verified fixes for cleanup racing a parked record
  read and cleanup racing combined analysis queued after awaited focus ranking.
  Evidence: `test/ErrorGuidedStructuralEvolution/AnalyzeParallelSerialised.ts`;
  the reviewer's independent cleanup run passed all four cases.
  `git diff --check` also passed.

## Test Plan

- Historical replay: all five current shared-worker cases fail on `v7.1.48` at
  the result-delivery assertion after training finalised inside its window.
- Current head: Spec reviewer independently ran **12 native-result tests**, **11
  attribution tests** and **11 placement tests**, all passing. Placement covers
  discovery reserved before telemetry, multiple reserved workers, a sole healthy
  worker, cross-pool borrowing and deferral, cancelled requests, late responses,
  failed initialisation and retry eligibility.
- Existing recording, ranking and record-loading tests now await their
  asynchronous APIs without changing their behavioural assertions. Existing
  worker load-spreading and scheduling-log doubles expose the new state query;
  their assertions retain their previous meaning.
- `test/ErrorGuidedStructuralEvolution/AnalyzeParallelNonBlocking.ts` replaces
  the stale descriptor-only assertion that every data call stays synchronous
  with process-exit behaviour coverage for all five heavy native operations. The
  blocking control and asynchronous success/failure assertions remain. Focused
  file run: **8 passed**; independent Standards review: clean.
  - Obsolete base behaviour: the test
    `RUST_DISCOVERY_SYMBOLS declares only analyze_parallel non-blocking (Issue #4126)`
    required every data symbol except `analyze_parallel` to stay synchronous;
    the base's descriptor map is no longer true because all five heavy
    operations are now awaited. Remaining behaviour: a worker blocked in a
    native call must not keep the process alive after `terminate`, plus the
    blocking control. Covering tests:
    `test/ErrorGuidedStructuralEvolution/AnalyzeParallelNonBlocking.ts::a worker blocked in <symbol> does not keep the process alive after terminate (Issues #4126, #4216)`
    for `analyze_parallel`, `record_discovery`, `read_discovery_records_ffi`,
    `merge_discovery_parquet` and `rank_focus_neurons`.
  - `test/docs/GpuAccelerationDoc.ts` only adapts to `getGpuBackendInfo()`
    returning a promise (`async fn` and `await`); its assertions and the
    documented behaviour are unchanged.
- Cancelled-discovery diagnostics: two new cases in
  `test/workers/WorkerExecutionAttribution.ts` cancel a discovery whose
  synchronous `free_discovery_result` call is unanswered, then fire the training
  watchdog. The timeout reason and quarantine log name the cancelled discovery
  and symbol while keeping the in-window finalisation provenance; once the
  native call exits or the response arrives the discovery no longer blames
  training, and a late entry from the cancelled request is retained until then.
  The existing completed-discovery case still shows a finished discovery cannot
  blame later training.
- Cleanup regressions preserve the Parquet directory and creature until a parked
  record read and its continuation settle, and until combined analysis queued
  after awaited focus ranking settles. Both were observed failing before the
  cleanup fix, then passing. Independent Standards review ran
  `deno test -A --no-lock --filter 'cleanup ' test/ErrorGuidedStructuralEvolution/AnalyzeParallelSerialised.ts < /dev/null`:
  **4 passed**.
- Changed-file focused suite with deterministic discovery, stdin from
  `/dev/null`: **93 passed, 0 failed, 20 ignored**. Formatting, lint and
  `git diff --check` passed.
- Cancelled-discovery diagnostics round: `deno fmt`, `deno lint` and
  `deno check` pass for the changed files, and the attribution, placement,
  native-result and `test/NEAT` suites pass (**87 passed, 0 failed**). The full
  gate below ran at the preceding head, before this round's change to
  `WorkerHandlerBase.ts`.
- `DENO_JOBS=2 QUALITY_TRACE_LEAKS=0 ./quality.sh < /dev/null` (preceding head):
  **passed — 10,814 tests, 0 failed, 55 ignored**, including formatting, lint,
  shell syntax, type checks and pinned WASM verification. The UUID and semantic
  version stability gates passed. Optional real Discovery library verification
  was skipped because that library is absent; this supplies no released-host or
  real GPU evidence.

## Deno regression avoided

Uses Deno tooling and its built-in `node:async_hooks` implementation; no Node
package, date/time dependency or test runner was introduced. No creature UUID,
neuron UUID, semantic version or external identity format changed.

## Merge verification

Independent Spec review: four criteria met, released-host closing evidence
missing. #4216 remains open until that authentic released-fix GRQ log is
available. This run does not publish a release, create the PR or close the
issue.
