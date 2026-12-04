# PR summary — Issue #4200

## Summary

NEAT-AI now honours `NEAT_AI_DISCOVERY_GPU=off` itself. When the variable
disables the GPU, NEAT-AI never calls the Discovery library's
`check_gpu_available` or `analyze_parallel` symbols. Those two symbols were the
only path from NEAT-AI into the library's wgpu instance, which is what loads
Vulkan/Mesa/libLLVM into the process on a CPU-only host.

When the GPU is allowed, **no GPU driver is ever entered by the evolution
process**. Every GPU probe and analysis pass, from a worker or a direct caller,
runs in a separate, version-matched `neat_ai_discovery` child process owned by a
Discovery process lifecycle (NEAT-AI-Discovery #2588). Once a worker's teardown
has begun, that worker also starts no GPU probe, native analysis pass or fresh
Discovery library load, whatever the variable says. Three layers enforce this:

- **Process-owned lifecycle.** The parent opens a lifecycle per real worker
  (`open_gpu_process_lifecycle`) and passes its id to the worker; the worker
  puts it in every `analyze_parallel` request (`gpuLifecycleId`) and probes
  through `check_gpu_available_in_lifecycle`. A direct (non-worker) caller opens
  a short-lived lifecycle of its own around the call, so there is no in-process
  path. Cooldown history persists within a worker lifecycle, but not between
  short-lived direct-call lifecycles. `beginTeardown()` calls
  `close_gpu_lifecycle` **synchronously**: that rejects new registrations and
  terminates owned children before it returns. The bounded, non-blocking
  `teardown_gpu_lifecycle` drain is then dispatched, the checkpoint is
  persisted, and the drain is collected afterwards on one budget shared by every
  worker (5 s by default). A pending drain is not a confirmed process exit: the
  worker is marked unreclaimable and the library stays mapped.
- **A JavaScript latch.** A shared-memory latch, set after native admission
  closes, refuses new calls from JavaScript (including a library load) without a
  native round trip. The same buffer counts native calls in flight, and the
  bounded teardown waits for that count to reach zero, on its step budget, after
  the persist and before any `terminate()`.
- **Memory budget.** Child resident memory
  (`discovery_gpu_child_memory_usage_bytes`) is added to host RSS for the
  native-budget guard, and a child over budget triggers memory-pressure
  cancellation. The guard runs on the live path: while each analysis pass is
  awaited, a timer samples host plus child memory every second, and a pass the
  guard cancelled is dropped, so it contributes no candidates.

**Compatibility.** The library and its executable must be built together, using
Discovery's `scripts/runlib.sh`, from `378974a11768dd0432fb08c5089fdd1c4e1f37f9`
(the immutable CI pin) or later. The required symbols are
`open_gpu_process_lifecycle`, `close_gpu_lifecycle`, `teardown_gpu_lifecycle`,
`check_gpu_available_in_lifecycle` and `discovery_gpu_child_memory_usage_bytes`;
the executable is resolved beside the library or in the sibling `bin` directory.
Against an older library or a missing executable, **GPU analysis stops
working**: `openWorkerDiscoveryGpuLifecycle()` returns `undefined` (one warning
logged), a worker is sent lifecycle id `0` and every probe and analysis pass is
refused with `native GPU lifecycle unavailable; upgrade NEAT-AI-Discovery`, and
a direct `analyzeParallel` returns
`Discovery GPU process unavailable; rebuild
NEAT-AI-Discovery`. This is
deliberate fail-closed behaviour with no fallback to in-process GPU
initialisation; non-GPU recording is unaffected. See
[GPU acceleration](../../GPU_ACCELERATION.md) for the ABI and upgrade steps.

A worker that skips a discovery request because its teardown has begun logs
`Discovery skipped: worker teardown has begun …` instead of blaming a missing
library.

The `Discovery GPU-off regression` workflow runs the GPU-off and teardown tests
against a real Discovery library and executable built at the pinned commit, and
runs Discovery's own `lifecycle_tests::`, `gpu_process::tests::` and
`issue_2588_gpu_process_worker` suites. A validator,
`test/ci/DiscoveryGpuOffWorkflow.ts`, pins the workflow's load-bearing settings
with positive and negative cases. The GRQ-7 closing evidence needs a production
pass (see Acceptance Criteria). Part of #4200.

## Spec

### Intent and Rationale

- GRQ-7 exports `NEAT_AI_DISCOVERY_GPU=off`, but nothing in this process read
  it. NEAT-AI-Discovery's `Develop` (`f265853`) had no reader either. Its
  `create_wgpu_instance_safely` builds a Vulkan instance on every probe and
  every analysis pass. Discovery PR #2589 (issue #2588) adds a native reader
  (`parse_gpu_mode`) and the process-owned lifecycle this PR consumes.
- The variable gate sits on NEAT-AI's side of the FFI boundary, so it works
  whatever Discovery build a host has installed. The teardown guarantee needs
  the process-owned lifecycle: a JavaScript latch cannot reach a native call
  already dispatched, and an in-process permit cannot stop a native thread that
  is between registration and driver entry. Running the driver in a killable
  child is what lets teardown refuse a start it cannot otherwise observe.

### Essential Design Decisions

- **One owner for the refusal rule.** `discoveryGpuRefusalReason()` in
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts` checks
  the teardown latch first, then the variable. Callers are
  `isRustGpuAvailable()`, `getGpuBackendInfo()` and `analyzeParallel()`
  (`analyzeParallel()` checks again just before the FFI call, and before the
  `requireGpu` guard, so `requireGpu: false` cannot bypass it).
  - Accepted values are exactly those Discovery's `parse_gpu_mode` accepts:
    unset or empty, `auto` and `on` allow the GPU, `off` disables it. Any other
    value (including `1`, `true`, `yes`, `0`, `false`) fails closed and the
    reason quotes the value, truncated to 32 characters.
  - The refusal returns the same `{ success: false, error }` shape as the
    existing "GPU adapter not available" refusal.
- **Process-owned GPU lifecycle.** `openWorkerDiscoveryGpuLifecycle()` in
  `RustDiscoveryLibrary.ts` opens one lifecycle per real worker, in the parent,
  before the worker can dispatch native work.
  - `WorkerHandler` sends the id in the init request
    (`discoveryGpuLifecycleId`); `WorkerProcessor` adopts it. A direct caller
    gets no worker lifecycle (`undefined`) and opens its own short-lived one in
    `analyzeParallel` and in the probe, closed again afterwards; a real worker
    whose library lacks the ABI gets `0`.
  - `WorkerHandlerBase.beginTeardown(drainBudgetMS?)` calls `closeAdmission()`.
    The synchronous `close_gpu_lifecycle` step runs first, so new registrations
    are refused and owned children are terminated before `beginTeardown()`
    returns; the non-blocking `teardown_gpu_lifecycle(id, timeoutMS)` drain is
    then started and its promise kept. `awaitNativeIdle()` awaits it, together
    with the latch's in-flight count, within its timeout. The parent's event
    loop never waits on the drain, so the checkpoint is persisted first.
  - A refused call reports `gpu_lifecycle_closed`; an unknown or closed id is
    refused the same way.
  - The library handle is kept mapped (never `dlclose`d) unless the lifecycle
    drained and no native call is in flight. A drain that times out leaves the
    worker marked unreclaimable and the library mapped.
- **The teardown latch**
  (`src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts`)
  is two `Int32` cells in a `SharedArrayBuffer` (teardown state, then the count
  of native calls in flight), owned per `WorkerHandlerBase`.
  - `WorkerHandler` posts it only to a real worker, and `WorkerProcessor` adopts
    it. `runBoundedEvolveTeardown` calls `beginTeardown()` before the persist,
    and `terminate()` calls it again.
  - The worker reads it with `Atomics.load`. Once set, `loadRustLibrary` and the
    memory-symbol load also refuse to `dlopen` the library.
  - `DataRecorder.recordDirectory` names teardown in its skip message when the
    latch is why the library is not enabled.
- **Native calls in flight are awaited before terminate.** `analyzeParallel` and
  the GPU probe register the call with `enterDiscoveryNativeCall()` before the
  FFI call and release it in a `finally`; the register step increments the count
  and _then_ re-reads the latch, and the parent sets the latch and _then_ reads
  the count, so each call is either refused or seen by the parent's wait.
  `runBoundedEvolveTeardown` runs the wait as step 1b, after the persist and
  before `terminate()`; all workers wait concurrently on one budget. A call that
  outlives the budget is named in a warning and its worker is terminated anyway.
- **Child memory counts, on the live path.** `signalDiscoveryMemoryPressure`
  adds the child resident bytes to host RSS (never when host RSS is unknown,
  which keeps the legacy heap safeguard) and cancels when the children alone
  exceed the native budget. That helper had no production caller, and the evolve
  loop's heap checks read only Deno process memory, so a parent under budget
  with parent plus children over it was never cancelled.
  `runAnalysisUnderMemoryGuard` (`DiscoveryAnalysisMemory.ts`) now wraps the
  `analyzeParallel` call in `ensureRustCombinedAnalysis`, the entry every
  discovery pass uses. `DataRecorder` hands it `config.memory` through
  `DiscoverStructureOptions.memoryConfig`. A tick that decides to cancel signals
  Discovery and marks the pass cancelled; the pass then returns an unavailable
  result and is not cached, whatever the native call returned. The timer is
  cleared when the pass ends, and monitoring disabled means no timer.
- **Discovery is pinned, not declared.** NEAT-AI-Discovery is not declared in
  any NEAT-AI manifest. The workflow pins
  `DISCOVERY_REV: 378974a11768dd0432fb08c5089fdd1c4e1f37f9`, the merged
  Discovery revision on `Develop` (identical tree to the reviewed PR head), and
  builds both the library and the `neat_ai_discovery` executable. Move the pin
  when the FFI contract changes.
- **Outcome-based tests.** Tests assert outcomes: the returned probe and
  analysis results, the GPU driver libraries mapped in `/proc/self/maps`
  (`test/architecture/_discoveryGpuLibs.ts` owns that matcher), and what a real
  child process does after closure. Nothing in `src/` exists only for a test.

### Undiscoverable Facts

- `Intent revalidation: unverified — reviewed Develop@f66caa577f4d — since 2026-12-01T03:05:08Z (issue opened)`.
  Classification: **actionable**. An earlier run found 0 commits touching
  `INTENT.md`, `RustDiscoveryLibrary.ts`, `RustDiscoveryOperations.ts` and
  `BoundedEvolveTeardown.ts` since the issue opened; `Develop` has since moved
  and this branch merged it. The GRQ paths the issue names are in the GRQ
  repository.
- **Restart.** This branch restarts the work of the closed PR #4201, which was
  closed after its feedback lane stalled on the native in-flight finding. The
  in-process admission design that followed (a native permit per probe, drained
  at teardown) was replaced by the process-owned lifecycle because a thread that
  has registered but not yet entered the driver cannot be refused in-process
  once the drain times out.
- **Issue claim about Discovery #2025.** The issue says the variable is
  "honoured only from NEAT-AI-Discovery #2025 onward". In fact
  stSoftwareAU/NEAT-AI-Discovery#2025 is a closed documentation issue. The
  native reader arrives with #2588 (PR #2589), which the workflow pins.
- **Driver mapping on the runner.** The Linux runner has no usable GPU, so the
  real library maps no GPU driver there even without the guard. The
  `/proc/self/maps` check therefore does not discriminate on the runner; the
  refusal assertions do.

## Evidence

Backend-only change; no UI files touched.

```mermaid
flowchart TD
    T[runBoundedEvolveTeardown start / WorkerHandler.terminate] --> N[closeAdmission: close_gpu_lifecycle sync, then non-blocking teardown_gpu_lifecycle drain on shared budget]
    N --> L[(per-worker SharedArrayBuffer latch)]
    A[isRustDiscoveryEnabled / getGpuBackendInfo / analyzeParallel] --> B{discoveryGpuRefusalReason}
    L --> B
    B -- "teardown begun" --> C2["refusal naming teardown; no library load"]
    B -- "NEAT_AI_DISCOVERY_GPU=off or unrecognised" --> C["{ available: false, reason } / { success: false, error } naming the variable"]
    B -- "lifecycle id 0 (old library or no executable)" --> C3["refusal: native GPU lifecycle unavailable"]
    B -- "unset / on / auto" --> D[check_gpu_available_in_lifecycle / analyze_parallel with gpuLifecycleId]
    D --> P{owned child registration}
    N -.closes registration, kills owned children.-> P
    P -- "lifecycle closed" --> C4["gpu_lifecycle_closed; no driver start"]
    P -- "registered" --> W[neat_ai_discovery child process: wgpu instance]
    C --> E[No wgpu instance, no Vulkan/Mesa load; evolution continues]
```

- **`test/architecture/DiscoveryGpuOffProcess.ts`** runs the real
  `RustDiscoveryLibrary.ts` / `RustDiscoveryOperations.ts` path in a child
  process started with a cleared environment plus `NEAT_AI_DISCOVERY_GPU=off`
  and `NEAT_SCORER_GPU=off`. It asserts that the probe reason names the
  variable; that `analyzeParallel({ requireGpu: false })` is refused, naming the
  variable; that one full `recordDirectory` discovery pass completes with no
  `analyze_parallel` proposal (the TypeScript harmful-neuron and squash analyses
  never touch the GPU and may still propose); and that on Linux
  `/proc/self/maps` holds no `libvulkan`/`libEGL`/`libGL`/`libGLX`/`libLLVM`
  after the probe, the analysis call and the full pass. A positive control maps
  a copy of `libm` named `libvulkan.so.1` and asserts the matcher sees it.
  - Explicit on-values: three more children start with the variable set to `on`,
    `auto` and `ON`. With the real library (lane only) each asserts the probe
    reason and analysis error report no missing process, executable or version
    mismatch, never name the variable, and that no GPU driver library is mapped
    into the evolution process. Without a library they assert the library
    reports unavailable.
- **`test/architecture/DiscoveryTeardownLatch.ts`** runs a real worker thread
  that adopts the latch and loads the library when one is installed.
  - The worker is released while `runBoundedEvolveTeardown` persists, after
    teardown has begun, and each entry point is refused naming teardown: for a
    library loaded before teardown, for a probe cached before teardown, and for
    a pass already past `analyzeParallel`'s first check. These park in
    JavaScript, not inside a native call.
  - `Discovery native lifecycle: parent closure reaches worker analysis` (lane
    only) opens a real lease, closes admission from the parent
    (`closeAdmission()` is `true`) with the JavaScript latch still open, and
    lets the worker dispatch `analyze_parallel`; the library refuses it with
    `gpu_lifecycle_closed`.
  - `Discovery native lifecycle: closure kills an already dispatched GPU child`
    (lane, Linux) drives the real Deno FFI against the real native supervisor,
    with a stand-in shell script as the owned child. An analysis is dispatched
    and authorised, the child parks before its simulated driver boundary (a
    marker file is written only if it is ever allowed to continue), and only the
    native lifecycle is closed. The test asserts that closure reports status 2,
    that the drain confirms the child was reaped, that the analysis fails with
    `gpu_lifecycle_closed`, and that the child never wrote the "late" marker, so
    the driver boundary was not reached after closure. This is the regression
    for work already dispatched when teardown starts; it does not run a real
    wgpu driver.
- **`test/architecture/DiscoveryTeardownNativeInFlight.ts`** covers the
  JavaScript in-flight count with a stand-in call registered through the same
  function production uses: a registered call stays in flight after `begin()`; a
  refused call registers nothing; the wait wakes when the last call leaves; and
  a real worker released after closure cannot register another native call. The
  production-handler tests below cover confirmed and unconfirmed drains.
- **`test/architecture/DiscoveryTeardownWorkerInit.ts`** drives the production
  path: a non-direct `WorkerHandler` spawns the real worker, whose init request
  carries the latch and whose `WorkerProcessor` adopts it. After
  `beginTeardown()` a `discover` request resolves with no proposals and the
  worker logs `Discovery skipped: worker teardown has begun`; a control handler
  that has not begun teardown reaches discovery.
  `Teardown: lifecycle-backed handlers preserve checkpoints and report native drain outcomes`
  (lane, Linux, needs `rustc`) compiles a controlled FFI fixture whose drains
  stall and asserts native probe results before and during persistence, a
  durable checkpoint, and terminated workers reported unreclaimable while the
  external gate is held. A second case releases the gate during persist; the two
  native drains must rendezvous to return confirmed, reclaimable workers. Each
  case runs in a child process.
- **`test/architecture/DiscoveryGpuPolicy.ts`** covers the value table through
  an injected `EnvReader`.
- **`test/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts`** pins that
  isolated child RSS counts toward the host budget, and that an unknown host RSS
  keeps the legacy heap safeguard instead of being replaced by the child figure.
- **`test/ErrorGuidedStructuralEvolution/AnalysisChildMemoryGuard.ts`** drives
  `ensureRustCombinedAnalysis` with host RSS under the native budget and host
  plus child RSS over it: the pass is cancelled and returns no candidates and no
  cache entry. A second case with the children inside the budget keeps the
  pass's candidates. The sampling seams are injected; there is no timing
  assertion.
- **Teardown ordering and budget sharing** are asserted only through production
  handlers, in `DiscoveryTeardownWorkerInit.ts` above (persist while native
  drains stall, a shared overlapping budget, workers reported unreclaimable).
  Mock-interaction tests of the call order were removed from
  `test/creature/BoundedEvolveTeardown.ts`.
- **Native behaviour, in Discovery's own tests.** The workflow also runs
  `lifecycle_tests::`, `gpu_process::tests::` and
  `issue_2588_gpu_process_worker` at the pinned revision. Those live upstream,
  not in this repository.
- **`test/ci/DiscoveryGpuOffWorkflow.ts`** checks the lane's declarative
  configuration only, parsed from the YAML as data: trigger coverage, a job
  time bound and the 40-hex `DISCOVERY_REV`. The executable lane verifies the
  required-library failure and real integration outcomes. It does not assert
  step labels or a particular draft-guard expression spelling. The production
  handler tests verify refusal and checkpoint/drain outcomes without exposing
  the protected latch buffer.
- **Issue numbers added as provenance:** #4200 — "SIGABRT on a GPU-off Linux
  host: Mesa gets loaded in-process anyway …" (this issue).

## Reproduction

- **symptom** — with `NEAT_AI_DISCOVERY_GPU=off` exported, NEAT-AI still probed
  and ran the GPU. Mesa loaded in-process
  (`*** MESA_GLSL_CACHE_DISABLE is
  deprecated …` ×6), and the process aborted
  with `: CommandLine Error: Option 'use-dbg-addr' registered more than once!`
- **status** — `partial` — reason: an earlier run of this issue watched the
  regression test fail and then pass. It failed against the base-branch
  `RustDiscoveryLibrary.ts`/`RustDiscoveryOperations.ts`, with a real library
  built from NEAT-AI-Discovery `08f1f513`: the probe reported
  `no usable GPU detected`, not the variable. It passed after the fix. The
  SIGABRT itself needs GRQ-7's Mesa/LLVM stack, which is not in this container.
- **regression test** —
  `test/architecture/DiscoveryGpuOffProcess.ts::DiscoveryGpuOff: the probe reports the GPU unavailable and names the variable`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — With `NEAT_AI_DISCOVERY_GPU=off` (and `NEAT_SCORER_GPU=off`), no
  wgpu instance is created and no Vulkan/EGL/Mesa library is mapped into the
  process — evidence:
  `test/architecture/DiscoveryGpuOffProcess.ts::DiscoveryGpuOff: a full discovery pass completes with no structural proposal`,
  `test/architecture/DiscoveryGpuOffProcess.ts::DiscoveryGpuOff: no GPU driver library is mapped on Linux`,
  `.github/workflows/discovery-gpu-off.yml` — reviewer: partial — reason: the
  test runs one full `recordDirectory` pass with the GPU off and checks
  `/proc/self/maps` after it. Neither the runner nor this container has a
  Vulkan/Mesa stack, so the maps assertion would also pass without the fix; the
  refusal assertions are what fail without it. Making the maps check bite needs
  the lane to install a software Vulkan stack plus a control that a GPU-allowed
  child maps `libvulkan`, which could not be verified here (no root).
- **partial** — No GPU/driver initialisation can start on a worker thread after
  teardown has begun (the path from GRQ #4126/#4489) — evidence:
  `test/architecture/DiscoveryTeardownWorkerInit.ts::Teardown: a real worker refuses discovery naming teardown once its handler begins teardown`,
  `test/architecture/DiscoveryTeardownLatch.ts::Discovery native lifecycle: parent closure reaches worker analysis`,
  `test/architecture/DiscoveryTeardownLatch.ts::Discovery native lifecycle: closure kills an already dispatched GPU child`,
  `src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts`,
  `.github/workflows/discovery-gpu-off.yml` — reviewer: partial — reason: the
  driver now runs only in an owned child process, never in the evolution
  process. Teardown closes registration and terminates owned children
  synchronously, before the checkpoint persist, so there is no in-process window
  between registration and driver entry left to race. The two native lifecycle
  tests exercise this through real Deno FFI, but run only in the lane (they need
  a real library and executable, which this container lacks), and have not run
  on GitHub Actions yet. A child that does not confirm exit within the shared
  drain budget is reported as not drained and its worker is not reclaimed.
- **missing** — Closing evidence: a quoted `location`/`EvolveApp` line from a
  later GRQ-7 pass that finishes with no `MESA_` banner in stderr and no
  `oom-location-*-134.txt` — reviewer: missing — reason: this needs a production
  GRQ-7 pass after this change ships; it cannot be produced from this container.
- **unrequested** — Fail-closed parsing of the variable and a raw value echoed
  truncated to 32 characters — reviewer: unrequested — reason: GRQ exports
  `off`, and fail-closed handling stops a typo from bringing the GPU back on a
  CPU-only host. The accepted set equals Discovery's `parse_gpu_mode`.
- **unrequested** — `getGpuBackendInfo()` returns early with a reason naming the
  variable, and the new `GPU disabled: …` info log — reviewer: unrequested —
  reason: the reported backend state should match the refusal.
- **unrequested** — Child resident memory counted toward the native memory
  budget (`DiscoveryAnalysisMemory.ts`) — reviewer: unrequested — reason:
  isolating the GPU work moves its memory out of host RSS, so the budget guard
  must still see it.
- **unrequested** — `test/ci/DiscoveryGpuOffWorkflow.ts`, the validator for the
  lane's YAML shape — reviewer: unrequested — reason: it guards the settings
  that make the criterion 1 lane bite, and asserts declarative properties only.
- **unrequested** — The doc updates (`docs/GPU_ACCELERATION.md`,
  `docs/troubleshooting/DISCOVERY.md`, `docs/DISCOVERY_ARCHITECTURE.md`,
  `mod.ts`, `CHANGELOG.md`), the handover note
  `docs/archive/handover/issue-4200.md`, and the `docs/cspell.json` words —
  reviewer: unrequested — reason: the docs describe the behaviour and the
  required Discovery ABI, the handover note records an interrupted run, and the
  words let the spell-check gate accept the new terms.
- **unrequested** — `deno.json` version 7.1.46 → 7.1.47 — reviewer: unrequested
  — reason: the worker's auto-increment commit on the carried-over branch.

The `DataRecorder.ts` skip-message change was judged traceable to criterion 2
(it names the teardown refusal), so it is not listed as unrequested.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — No violations in the whole diff. The repository has no
  `CODING-STANDARDS.md`; the checks used `AGENTS.md` and
  `docs/ENGINEERING_PRINCIPLES.md`. Areas checked:
  - tests assert behaviour (child reports, log output, mapped libraries, what a
    child process does after closure), not which internal method ran;
  - no timing APIs and no `Deno.env.set`/`delete` in tests; children get a
    cleared, injected environment;
  - logging through `getLogger()` only, with no `console.*` in `src/` and no
    `@std/log`;
  - no in-process fallback for GPU work: a missing or incompatible executable
    fails closed;
  - nothing in `src/` exists only for a test;
  - Australian English and NEAT-AI terminology;
  - the UUID, semantic-version and synapse-identity invariants are untouched;
  - `deno fmt --check`, `deno lint` and `deno check` are clean.
  - A workflow invariant that was once documented but unvalidated now has a
    positive and a negative case in `test/ci/DiscoveryGpuOffWorkflow.ts`.

## Test Plan

- **Added** `test/architecture/DiscoveryGpuPolicy.ts`,
  `test/architecture/DiscoveryGpuOffProcess.ts`,
  `test/architecture/DiscoveryTeardownLatch.ts`,
  `test/architecture/DiscoveryTeardownWorkerInit.ts`,
  `test/architecture/DiscoveryTeardownNativeInFlight.ts`,
  `test/architecture/_discoveryGpuLibs.ts` (the matcher helper) and
  `test/ci/DiscoveryGpuOffWorkflow.ts`; added two cases to
  `test/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts` and
  `test/ErrorGuidedStructuralEvolution/AnalysisChildMemoryGuard.ts`. No change
  remains to `test/creature/BoundedEvolveTeardown.ts`.
- **Edited** `test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts`.
  - Obsolete base behaviour: the mirror's pinned wire list had nine kinds.
  - Remaining behaviour: the list is still the exact sorted set of snake_case
    wire spellings, and every other case is unchanged. It now also pins
    `gpu_lifecycle_closed`, the kind a refused GPU call reports once its
    lifecycle is closed.
  - Covering paths:
    `test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts::errorKind mirror carries Discovery's snake_case wire spellings`,
    and
    `test/architecture/DiscoveryTeardownLatch.ts::Discovery native lifecycle: parent closure reaches worker analysis`
    (lane only).
- **This head, no library installed.** `deno fmt --check`, `deno lint` and
  `deno check mod.ts` are clean. `deno test -A --parallel` over
  `test/ci/DiscoveryGpuOffWorkflow.ts`, `test/architecture/Discovery*.ts`,
  `test/creature/BoundedEvolveTeardown.ts`,
  `test/multithreading/WorkerHandler.ts`,
  `test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts` and
  `test/ErrorGuidedStructuralEvolution/DiscoveryAnalysisMemory.ts`,
  `test/ErrorGuidedStructuralEvolution/AnalysisChildMemoryGuard.ts`,
  `test/ErrorGuidedStructuralEvolution/AnalysisMemoryBudgetWiring.ts`,
  `test/discovery/AnalysisEnsureCombinedAnalysis.ts` and
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisChunking.ts` gave 115
  passed, 0 failed, 4 ignored. The ignored cases need a real Discovery library
  (`NEAT_AI_DISCOVERY_REQUIRE_LIB=1`) and run only in the lane.
- **Gate:** the full `./quality.sh` test lane needs `rust_scorer`, which is not
  on PATH in this container.
  <!-- vibe-quality-gate-skipped reason="full ./quality.sh test lane needs rust_scorer, absent from this container; targeted suites passed" -->
- **Not verified here:** the workflow on GitHub Actions, including the build of
  the pinned Discovery revision and its `lifecycle_tests::`,
  `gpu_process::tests::` and `issue_2588_gpu_process_worker` suites; the
  lane-only tests, which need the real library and executable; a lane with a
  software Vulkan stack; the behaviour against a Discovery library without the
  process ABI beyond the logic in `openWorkerDiscoveryGpuLifecycle()`; and any
  behaviour on GRQ-7.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
