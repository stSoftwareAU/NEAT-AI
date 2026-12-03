# PR summary — Issue #4200

## Current process-owned implementation

The historical in-process admission design below has been superseded by
Discovery's process-owned lifecycle. Build the matching library and executable
at `3584029eff6f08af87b4023c539d2bb623f47c83` (the immutable CI pin) using
Discovery's `scripts/runlib.sh`. See [GPU acceleration](../../GPU_ACCELERATION.md)
for the current ABI and migration instructions. The parent closes admission
synchronously, persists the checkpoint, then drains/reaps asynchronously within
one shared budget. Unconfirmed child exit is not a successful drain. Both
worker and direct GPU calls are isolated, with no in-process fallback.

## Historical notes (superseded where they conflict)

## Summary

NEAT-AI now honours `NEAT_AI_DISCOVERY_GPU=off` itself. When the variable
disables the GPU, NEAT-AI never calls the Discovery library's
`check_gpu_available` or `analyze_parallel` symbols. Those two symbols are the
only path from NEAT-AI into the library's wgpu instance, which is what loads
Vulkan/Mesa/libLLVM into the process on a CPU-only host.

Once a worker's teardown has begun, that worker also refuses to start a GPU
probe, a native analysis pass or a fresh Discovery library load, whatever the
variable says. Two layers enforce this:

- **Native admission (NEAT-AI-Discovery #2588).** The parent opens a native GPU
  lifecycle for each real worker and passes its id to the worker. Every probe
  and analysis pass must be admitted by that lifecycle before the library
  creates a wgpu instance, adapter or device. At the start of the bounded evolve
  teardown (before the persist), and again in `terminate()`, the parent closes
  the lifecycle. Admission and closure share one native mutex, so a call is
  either admitted first or refused with `gpu_lifecycle_closed`. Closure is a
  non-blocking FFI call: it is dispatched for every worker at once, closes
  admission promptly, then waits natively (up to the teardown budget, or
  `GPU_LIFECYCLE_DRAIN_TIMEOUT_MS`, 5 s, by default) for permits already granted
  to be dropped. The parent's event loop never waits on it, so the checkpoint is
  persisted first and the wait is collected afterwards, once, on the one shared
  budget.
- **A JavaScript latch.** A shared-memory latch, set after native admission
  closes, refuses new calls from JavaScript (including a library load) without a
  native round trip. The same buffer counts native calls in flight, and the
  bounded teardown waits for that count to reach zero, on its existing step
  budget, after the persist and before any `terminate()`.

**Compatibility.** The native lifecycle needs a NEAT-AI-Discovery build that
exports `open_gpu_lifecycle`, `teardown_gpu_lifecycle` and
`check_gpu_available_in_lifecycle` and accepts `gpuLifecycleId` (Discovery
#2588; the workflow pins `10b633225a5247563b112f4aff2b1b055880210d`, the head of
Discovery PR #2589). Against an older library, **GPU analysis in workers stops
working**: `openWorkerDiscoveryGpuLifecycle()` returns `undefined`, the worker
is sent lifecycle id `0`, one warning is logged, and every worker probe and
analysis pass is refused with
`native GPU lifecycle unavailable; upgrade
NEAT-AI-Discovery`. This is
deliberate fail-closed behaviour, and the upgrade path is to rebuild Discovery
from that revision or later. Recording, and callers that open no lifecycle
(direct, non-worker use), are unaffected.

A worker that skips a discovery request because its teardown has begun now logs
`Discovery skipped: worker teardown has begun …` instead of blaming a missing
library.

A new `Discovery GPU-off regression` workflow runs the GPU-off and teardown
tests against a real Discovery cdylib built at that pinned commit, and runs
Discovery's own `lifecycle_tests::` suite. A validator,
`test/ci/DiscoveryGpuOffWorkflow.ts`, pins the workflow's load-bearing settings
with positive and negative cases. The GRQ-7 closing evidence needs a production
pass. Criteria 1 and 2 are partial and criterion 3 is missing (see Acceptance
Criteria). Part of #4200.

## Spec

### Intent and Rationale

- GRQ-7 exports `NEAT_AI_DISCOVERY_GPU=off`, but nothing in this process read
  it. NEAT-AI-Discovery's `Develop` (`f265853`) had no reader either: a search
  for the exact name found only `NEAT_AI_DISCOVERY_GPU_*` tuning variables. Its
  `create_wgpu_instance_safely` (`src/analysis/gpu/device.rs:185`) builds a
  Vulkan instance on every probe and every analysis pass. Discovery PR #2589
  (issue #2588, pinned below) adds a native reader (`parse_gpu_mode`) and the
  admission gate this PR consumes.
- The variable gate sits on NEAT-AI's side of the FFI boundary, so it works
  whatever Discovery build a host has installed. The teardown guarantee needs
  the native admission gate, because only the library can refuse instance
  creation on a thread that is already running.

### Essential Design Decisions

- **One owner for the rule.** `discoveryGpuRefusalReason()` in
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts` checks
  the teardown latch first, then the variable (`discoveryGpuDisabledReason()`).
  - Callers: `isRustGpuAvailable()`, `getGpuBackendInfo()` and
    `analyzeParallel()`. `analyzeParallel()` checks a second time just before
    the FFI call.
  - In the probe paths the check runs before the library load. In
    `analyzeParallel` it runs before the `requireGpu` guard, so
    `requireGpu: false` cannot bypass it.
  - Accepted values are exactly those Discovery's `parse_gpu_mode` accepts
    (`src/config/user_facing.rs`): unset or empty and `auto` and `on` allow the
    GPU, `off` disables it. Any other value, including `1`, `true`, `yes`, `0`
    and `false`, fails closed (treated as off) here and is classified invalid by
    Discovery, so the two sides never disagree. The fail-closed reason quotes
    the value, truncated to 32 characters.
  -
    - The refusal returns the same `{ success: false, error }` shape as the
      existing "GPU adapter not available" refusal.
- **Native GPU lifecycle (the teardown guarantee).**
  `openWorkerDiscoveryGpuLifecycle()` in `RustDiscoveryLibrary.ts` opens one
  Discovery lifecycle per real worker (`open_gpu_lifecycle`), in the parent,
  before the worker can dispatch native work.
  - `WorkerHandler` sends the id in the init request
    (`discoveryGpuLifecycleId`); `WorkerProcessor` adopts it. A direct worker
    gets no lifecycle (`undefined`), and a real worker whose library lacks the
    ABI gets `0`.
  - The worker serialises the id into every `analyze_parallel` request
    (`gpuLifecycleId`), and probes through `check_gpu_available_in_lifecycle`,
    so every wgpu instance creation holds a permit from that lifecycle.
  - `WorkerHandlerBase.beginTeardown(drainBudgetMS?)` calls `closeAdmission()`
    first. That dispatches the `nonblocking` FFI symbol
    `teardown_gpu_lifecycle(id, timeoutMS)`, which marks the lifecycle closed
    under the same mutex that grants admission, then waits natively for permits
    already granted, up to the budget the bounded teardown passes (default 5 s).
    `beginTeardown()` returns at once and sets the JavaScript latch; the
    resulting promise is kept and `awaitNativeIdle()` awaits it, together with
    the latch's in-flight count, within its timeout. An earlier revision made
    this call synchronously, which stalled the parent's event loop and the
    checkpoint persist once per worker (two stuck workers added ten seconds
    before the persist). The previous call before that passed a timeout of `0`,
    which returned without waiting, so a permit granted just before teardown but
    not yet at driver creation could still start a driver afterwards; the drain
    is the fix for that.
  - A refused call reports `gpu_lifecycle_closed`; an unknown or already closed
    id is refused the same way.
  - The library handle is kept mapped (never `dlclose`d) unless the lifecycle
    drained and no native call is in flight, so a native thread cannot lose its
    code. The parent never unloads the library under a live permit.
  - A library without the ABI: the lease is `undefined`, one warning is logged,
    and `discoveryGpuRefusalReason()` refuses every worker probe and analysis
    pass with `native GPU lifecycle unavailable; upgrade NEAT-AI-Discovery`.
    This fails closed and costs worker GPU analysis on such a host (see Summary,
    Compatibility).
- **The teardown latch**
  (`src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts`)
  is two `Int32` cells in a `SharedArrayBuffer` (the teardown state, then the
  count of native calls in flight), owned per `WorkerHandlerBase`. It stays for
  the JavaScript side of the boundary.
  - `WorkerHandler` posts it only to a real worker, and `WorkerProcessor` adopts
    it.
  - `runBoundedEvolveTeardown` calls `beginTeardown()` before the persist, and
    `terminate()` calls it again.
  - The worker reads it with `Atomics.load`. Once it is set, `loadRustLibrary`
    and the memory-symbol load also refuse to `dlopen` the library.
  - `DataRecorder.recordDirectory` names teardown in its skip message when the
    latch is why the library is not enabled, rather than "library not
    available". That message is also how a real worker's refusal is observed in
    `test/architecture/DiscoveryTeardownWorkerInit.ts`.
- **Native calls in flight are awaited before terminate.**
  - `analyzeParallel` and the GPU probe register the call with
    `enterDiscoveryNativeCall()` before the FFI call and release it in a
    `finally`. The register step increments the count and _then_ re-reads the
    latch, and the parent sets the latch and _then_ reads the count, so each
    call is either refused or seen by the parent's wait.
  - `runBoundedEvolveTeardown` runs the wait as step 1b, after the persist (so
    it can never cost the checkpoint) and before `terminate()`. All workers wait
    concurrently on one `budgetMS` (5 s by default), so teardown is delayed by
    at most one budget; the native drain they collect was dispatched before the
    persist and does not delay it. `TerminableWorker.awaitNativeIdle` is
    optional; a worker without it is only terminated, as before.
  - A call that outlives the budget is named in a warning and its worker is
    terminated anyway. NEAT-AI cannot stop a native thread that holds a permit;
    it refuses new admissions, waits, and keeps the library mapped.
- **Discovery is pinned, not declared.** NEAT-AI-Discovery is not declared in
  any NEAT-AI manifest (`deno.json` has no entry for it). The workflow pins
  `DISCOVERY_REV: 10b633225a5247563b112f4aff2b1b055880210d` (the head of
  Discovery PR #2589, fetched from `refs/pull/2589/head` so a deleted feature
  branch cannot break it). Move the pin when the FFI contract changes.
- **Outcome-based tests.** The tests assert outcomes: the returned probe and
  analysis results, and the GPU driver libraries mapped in `/proc/self/maps`
  (`test/architecture/_discoveryGpuLibs.ts` owns that matcher). Nothing in
  `src/` exists only for a test.

### Undiscoverable Facts

- `Intent revalidation: unverified — reviewed Develop@f66caa577f4d — since 2026-12-01T03:05:08Z (issue opened)`.
  Classification: **actionable**.
  - The worker's check was unverified. An earlier run of this issue ran
    `gh api "repos/stSoftwareAU/NEAT-AI/commits?sha=Develop&since=2026-12-01T03:05:08Z&path=<file>"`
    for `INTENT.md`, `RustDiscoveryLibrary.ts`, `RustDiscoveryOperations.ts` and
    `BoundedEvolveTeardown.ts`. Each returned 0 commits.
  - `Develop` has since moved; this branch merged it, so the check is not
    repeated for those later commits.
  - The GRQ paths the issue names are in the GRQ repository.
- **Restart.** This branch restarts the work of the closed PR #4201. That PR was
  closed after its feedback lane stalled on the native in-flight finding. Its
  branch sat directly on `Develop@f66caa57`, so its commits were fast-forwarded
  onto this branch unchanged. Later passes added the workflow validator, the
  real-worker teardown test, the full discovery pass in the GPU-off test, the
  teardown skip message and the JavaScript native-in-flight wait. The native
  lifecycle integration (Discovery #2588) closed the native-in-flight finding
  that the earlier head could only document. The latest pass narrowed the
  accepted values to Discovery's, drains admitted permits at teardown and
  rewrote this summary.
- **Issue claim about Discovery #2025.** The issue says the variable is
  "honoured only from NEAT-AI-Discovery #2025 onward". In fact
  stSoftwareAU/NEAT-AI-Discovery#2025 is a closed documentation issue. The
  native reader arrives with #2588 (PR #2589), which the workflow pins.
- **Driver mapping on the runner.** The Linux runner has no usable GPU, so the
  real library maps no GPU driver there even without the guard (observed in an
  earlier run). The `/proc/self/maps` check therefore does not discriminate on
  the runner; the refusal assertions do.

## Evidence

Backend-only change; no UI files touched.

```mermaid
flowchart TD
    T[runBoundedEvolveTeardown start / WorkerHandler.terminate] --> N[closeAdmission: non-blocking teardown_gpu_lifecycle id, drain on shared budget]
    N --> L[(per-worker SharedArrayBuffer latch)]
    A[isRustDiscoveryEnabled / getGpuBackendInfo / analyzeParallel] --> B{discoveryGpuRefusalReason}
    L --> B
    B -- "teardown begun" --> C2["refusal naming teardown; no library load"]
    B -- "NEAT_AI_DISCOVERY_GPU=off or unrecognised" --> C["{ available: false, reason } / { success: false, error } naming the variable"]
    B -- "worker lifecycle id 0 (old library)" --> C3["refusal: native GPU lifecycle unavailable"]
    B -- "unset / on / auto" --> D[check_gpu_available_in_lifecycle / analyze_parallel with gpuLifecycleId]
    D --> P{native admission permit}
    N -.closes admission.-> P
    P -- "lifecycle closed" --> C4["gpu_lifecycle_closed; no wgpu instance"]
    P -- "admitted" --> W[wgpu instance]
    C --> E[No wgpu instance, no Vulkan/Mesa load; evolution continues]
```

- **`test/architecture/DiscoveryGpuOffProcess.ts`** runs the real
  `RustDiscoveryLibrary.ts` / `RustDiscoveryOperations.ts` path in a child
  process. The child starts with a cleared environment plus
  `NEAT_AI_DISCOVERY_GPU=off` and `NEAT_SCORER_GPU=off`. It asserts:
  - the probe reason names the variable;
  - `analyzeParallel({ requireGpu: false })` is refused, naming the variable,
    when the library loads;
  - one full `recordDirectory` discovery pass (record, then analyse) over a
    small dataset completes with no `analyze_parallel` proposal (synapse or
    neuron additions, coordinated candidates, removal candidates, harmful
    synapse). With the real library every `analyze_parallel` call is refused
    naming the variable. `removeHarmfulNeurons` and squash candidates are not
    counted: the TypeScript harmful-neuron and squash analyses never touch the
    GPU and may still propose with it off;
  - on Linux, `/proc/self/maps` holds no
    `libvulkan`/`libEGL`/`libGL`/`libGLX`/`libLLVM` after the probe, the
    analysis call and the full pass.

  A positive control maps a copy of `libm` named `libvulkan.so.1` and asserts
  the matcher sees it.
- **`test/architecture/DiscoveryTeardownLatch.ts`** runs a real worker thread
  that adopts the latch and loads the library when one is installed.
  - The worker is released while `runBoundedEvolveTeardown` persists, which is
    after teardown has begun.
  - It then retries the entry points: each is refused, naming teardown. This
    holds for a library loaded before teardown, for a probe cached before
    teardown, and for a pass already past `analyzeParallel`'s first check.
  - The worker is parked in JavaScript, not inside a native call, so these cases
    do not cover a native call dispatched before teardown.
  - One more case,
    `Discovery native lifecycle: parent closure reaches worker
    analysis`,
    opens a real lease, closes admission from the parent
    (`await closeAdmission()` is `true`) and then lets the worker dispatch
    `analyze_parallel`. The native library refuses it with
    `gpu_lifecycle_closed` and the JavaScript latch was not what refused it
    (`teardownReason` is `null`). It runs only where a library is installed with
    `NEAT_AI_DISCOVERY_REQUIRE_LIB=1` (the lane), and is ignored otherwise.
- **`test/architecture/DiscoveryTeardownNativeInFlight.ts`** covers a native
  call dispatched before teardown. A real worker thread registers a call exactly
  as `analyzeParallel` and the probe do, then blocks on a shared gate, as a
  thread inside native code is blocked.
  - Latch cases: a call registered before teardown stays in flight after
    `begin()` until it leaves; a call refused for teardown registers nothing;
    the wait wakes when the last of two calls leaves; a buffer too small for the
    latch is rejected.
  - Teardown cases, through `runBoundedEvolveTeardown`: the worker's call
    returns 100 ms after the persist, and the recorded order is begin, persist,
    native call returned, terminate, with no call in flight at `terminate()`. A
    call that never returns is waited for only within a 100 ms budget, then the
    worker is still terminated and still counted. A worker with no
    `awaitNativeIdle` is terminated as before.
  - The call is a stand-in registered through the same function the production
    paths use, not a real `analyze_parallel`: no test in this file observes the
    native wgpu instance itself.
- **`test/architecture/DiscoveryTeardownWorkerInit.ts`** drives the production
  path: a non-direct `WorkerHandler` spawns the real worker, whose init request
  carries the latch and whose `WorkerProcessor` adopts it. After
  `beginTeardown()`, a `discover` request to that worker resolves with no
  proposals and the worker logs `Discovery skipped: worker teardown has begun`.
  A control handler that has not begun teardown reaches discovery and is not
  refused for teardown. Each case runs in a child process, because a worker's
  console is not the parent's.
  - Red-checked: with the `adoptDiscoveryTeardownLatch` call removed from
    `WorkerProcessor`, or with the init field set to `undefined` in
    `WorkerHandler`, the teardown case fails. The adopt-call removal also fails
    with the real library installed.
- **`test/architecture/DiscoveryGpuPolicy.ts`** covers the value table through
  an injected `EnvReader`: `on`, `auto` and blank allow the GPU, `off` disables
  it, and every other value (including `1`, `true`, `yes`, `0`, `false`, `no`,
  `none` and `disabled`) fails closed with a reason quoting the value.
- **`test/architecture/DiscoveryGpuOffProcess.ts`, explicit on-values.** Three
  more children start with `NEAT_AI_DISCOVERY_GPU` set to `on`, `auto` and `ON`
  and send the real probe plus one analysis request with an unreadable dataset
  to the native boundary. Each asserts the probe reason and the analysis error
  never name the variable or report an invalid configuration (a GPU need not
  exist). These run against the real library only in the lane; without one they
  assert the library reports unavailable. They were not run against a real
  library in this container.
- **`test/creature/BoundedEvolveTeardown.ts`, drain ordering.** Every worker's
  `beginTeardown` runs, with the shared budget, before the persist; the persist
  runs before any worker's `awaitNativeIdle`; the waits start together on one
  budget and overlap, so budgets never add. These use stub workers, so the
  native non-blocking call itself is covered only by the lane's real-library
  lifecycle test, which now awaits `closeAdmission()`.
- **Native admission, in Discovery's own tests.** The workflow also runs
  `cargo test --release --lib lifecycle_tests::` at the pinned revision. Those
  tests, which live upstream, park an admission and a driver-creation boundary
  to exercise the admit/teardown race and the drain. They are not in this
  repository's test tree.
- **`test/ci/DiscoveryGpuOffWorkflow.ts`** checks the lane's declarative
  configuration only, parsed from the YAML as data: the trigger shape, the draft
  guard and time bound, the 40-hex `DISCOVERY_REV`, that the build and test
  steps exist, and `NEAT_AI_DISCOVERY_REQUIRE_LIB: "1"` on the test step. For
  each invariant, a clone of the real file with only that invariant broken
  yields exactly one problem naming it. It does not inspect shell source: the
  build, the library load, the missing-library failure and the test run are
  exercised by the workflow itself (a step that runs the required-library test
  against a missing library and expects it to fail, then the real build and
  run).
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
  test now runs one full `recordDirectory` pass with the GPU off and checks
  `/proc/self/maps` after it. But neither the runner nor this container has a
  Vulkan/Mesa stack, so the maps assertion would also pass without the fix, and
  the lane has not run on GitHub Actions yet. The refusal assertions are what
  fail without the fix. Making the maps check bite needs the lane to install a
  software Vulkan stack (such as Mesa's CPU Vulkan driver), plus a control that
  the GPU-allowed child maps `libvulkan`. That could not be verified here: no
  root and no package lists.
- **partial** — No GPU/driver initialisation can start on a worker thread after
  teardown has begun (the path from GRQ #4126/#4489) — evidence:
  `test/architecture/DiscoveryTeardownWorkerInit.ts::Teardown: a real worker refuses discovery naming teardown once its handler begins teardown`,
  `test/architecture/DiscoveryTeardownLatch.ts::Discovery native lifecycle: parent closure reaches worker analysis`,
  `src/architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts`,
  `.github/workflows/discovery-gpu-off.yml` — reviewer: partial — reason: the
  parent now closes a native admission gate before it sets the latch, waits up
  to 5 s for admissions already granted, and the library refuses every later
  probe or analysis pass with `gpu_lifecycle_closed`. The remaining gaps:
  - a permit that is still held when the 5 s drain ends (an initialisation stuck
    inside the driver) cannot be stopped from NEAT-AI. Teardown then logs it,
    terminates the worker anyway and keeps the library mapped;
  - the drain and the admit/teardown race are tested in Discovery's own
    `lifecycle_tests::`, run by the lane, not by a test in this repository. No
    NEAT-AI test holds a native permit across `beginTeardown()` (the permit park
    point exists only in Discovery's test build), and the one NEAT-AI test that
    reaches the native refusal runs only with a real library, in the lane;
  - on a host whose Discovery library lacks the lifecycle ABI the guarantee is
    kept by refusing worker GPU work altogether (see Summary, Compatibility).
- **missing** — Closing evidence: a quoted `location`/`EvolveApp` line from a
  later GRQ-7 pass that finishes with no `MESA_` banner in stderr and no
  `oom-location-*-134.txt` — reviewer: missing — reason: this needs a production
  GRQ-7 pass after this change ships; it cannot be produced from this container.
- **unrequested** — Fail-closed parsing of the variable (any value other than
  unset, empty, `on`, `auto` and `off` is treated as off) and a raw value echoed
  truncated to 32 characters — reviewer: unrequested — reason: GRQ exports
  `off`, and fail-closed handling stops a typo from bringing the GPU back on a
  CPU-only host. The accepted set equals Discovery's `parse_gpu_mode`, so a
  value NEAT-AI allows is never one the library then refuses as invalid.
- **unrequested** — `getGpuBackendInfo()` returns early with a reason naming the
  variable, and the new `GPU disabled: …` info log — reviewer: unrequested —
  reason: the reported backend state should match the refusal.
- **unrequested** — `test/ci/DiscoveryGpuOffWorkflow.ts`, the validator for the
  lane's YAML shape — reviewer: unrequested — reason: it guards the settings
  that make the criterion 1 lane bite. The reviewer noted it is close to the
  "inspect source" kind of test that `AGENTS.md` discourages. The validator now
  parses the workflow as data and asserts only declarative properties of it; the
  earlier assertions on the shell text were removed after review.
- **unrequested** — The doc updates (`docs/GPU_ACCELERATION.md`,
  `docs/troubleshooting/DISCOVERY.md`, `docs/DISCOVERY_ARCHITECTURE.md`,
  `mod.ts`, `CHANGELOG.md`), the handover note
  `docs/archive/handover/issue-4200.md`, and the `docs/cspell.json` words —
  reviewer: unrequested — reason: the docs describe the new behaviour and the
  required Discovery ABI, the handover note records an interrupted run, and the
  words let the spell-check gate accept the new terms.
- **unrequested** — `deno.json` version 7.1.46 → 7.1.47 — reviewer: unrequested
  — reason: the worker's auto-increment commit on the carried-over branch.

The `DataRecorder.ts` skip-message change was judged traceable to criterion 2
(it names the teardown refusal), so it is not listed as unrequested.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — a workflow invariant was documented but not validated. The
  lane's pull_request trigger, the pinned Discovery build,
  `NEAT_AI_DISCOVERY_REQUIRE_LIB=1` and the test step were described as
  load-bearing, but no `test/ci/` check covered them — evidence:
  `.github/workflows/discovery-gpu-off.yml:60` — reason: fixed in this diff
  (`test/ci/DiscoveryGpuOffWorkflow.ts` adds a positive case and a negative case
  per invariant). This was found by the previous pass's review.
- **clean** — No violations in the whole diff. The repository has no
  `CODING-STANDARDS.md`; the checks used `AGENTS.md` and
  `docs/ENGINEERING_PRINCIPLES.md`. Areas checked:
  - tests assert behaviour (child reports, log output, mapped libraries), not
    which internal method ran;
  - no timing APIs and no `Deno.env.set`/`delete` in tests; children get a
    cleared, injected environment;
  - logging through `getLogger()` only, with no `console.*` in `src/` and no
    `@std/log`;
  - no TypeScript fallback for a WASM-only operation;
  - nothing in `src/` exists only for a test: the `DataRecorder` message is a
    production log line;
  - the tests leave no files in the repository or in `/tmp`;
  - Australian English and NEAT-AI terminology;
  - the UUID, semantic-version and synapse-identity invariants are untouched;
  - `deno lint`, `deno fmt --check` and `deno check` are clean on the changed
    files.

  Non-blocking notes:
  - the worker-init control case only checked that "teardown has begun" was
    absent. It now also asserts that the worker reached discovery (fixed in this
    diff);
  - with no Discovery library, the full-pass check passes trivially (documented
    in the file header; the lane requires the library);
  - on a host with no library at all, the teardown skip message names teardown
    rather than the missing library. No load would be attempted either way.

## Test Plan

- **Added** `test/architecture/DiscoveryGpuPolicy.ts`,
  `test/architecture/DiscoveryGpuOffProcess.ts`,
  `test/architecture/DiscoveryTeardownLatch.ts`,
  `test/architecture/DiscoveryTeardownWorkerInit.ts`,
  `test/architecture/DiscoveryTeardownNativeInFlight.ts`,
  `test/architecture/_discoveryGpuLibs.ts` (the matcher helper) and
  `test/ci/DiscoveryGpuOffWorkflow.ts`.
- **Edited** `test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts`.
  - Obsolete base behaviour: the mirror's pinned wire list had nine kinds.
  - Remaining behaviour: the list is still the exact sorted set of snake_case
    wire spellings, and every other case is unchanged. It now also pins
    `gpu_lifecycle_closed`, the kind a refused GPU call reports once its
    worker's lifecycle is closed.
  - Covering paths:
    `test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts::errorKind mirror carries Discovery's snake_case wire spellings`,
    and
    `test/architecture/DiscoveryTeardownLatch.ts::Discovery native lifecycle: parent closure reaches worker analysis`,
    which asserts a refused call returns `gpu_lifecycle_closed` (lane only).
- **This head, no library installed.** `deno fmt --check`, `deno lint` and
  `deno check` are clean. `deno test -A --parallel` over
  `test/ci/DiscoveryGpuOffWorkflow.ts`, `test/architecture/Discovery*.ts`,
  `test/creature/BoundedEvolveTeardown.ts`,
  `test/multithreading/WorkerHandler.ts` and
  `test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts` gave 72
  passed, 0 failed, 2 ignored. The two ignored cases are the require-library
  case and `Discovery native lifecycle: parent closure reaches worker analysis`,
  which run only in the lane.
- **Value table.** `DiscoveryGpuPolicy.ts` now pins that `1`, `true`, `yes`,
  `0`, `false`, `no`, `none` and `disabled` fail closed with a reason quoting
  the value, and that only `on`, `auto` (and blank) allow the GPU.
- **Earlier red checks (previous heads, not re-run here).** With the adopt call
  removed from `WorkerProcessor`, or with the init field set to `undefined` in
  `WorkerHandler`, the worker-init teardown case failed. With the wait step
  removed from `runBoundedEvolveTeardown`, the ordering case in
  `DiscoveryTeardownNativeInFlight.ts` failed. With
  `NEAT_AI_DISCOVERY_REQUIRE_LIB: "0"` in the workflow, the validator's
  real-file case failed.
- **DataRecorder suites:** the tests that import
  `recordDirectory`/`DataRecorder` pass one at a time. Under `--parallel`, one
  to three timing-sensitive cases (`DiscoverAnalysisChunking`,
  `AnalysisLoopHeapGuard`, `DiscoverAnalysisStallWarmup`) fail intermittently,
  and did at earlier heads with this PR's `DataRecorder.ts` change reverted.
- **Gate:** `./quality.sh --skip-tests` was last run on an earlier head. The
  full `./quality.sh` test lane needs `rust_scorer`, which is not on PATH in
  this container.
  <!-- vibe-quality-gate-skipped reason="full ./quality.sh test lane needs rust_scorer, absent from this container; targeted suites passed" -->
- **Not verified here:** the workflow on GitHub Actions, including the build of
  the pinned Discovery revision, `lifecycle_tests::` and the lane-only tests; a
  lane with a software Vulkan stack; a native permit held across
  `beginTeardown()` (the drain) from NEAT-AI's side; the behaviour against a
  Discovery library without the lifecycle ABI beyond the logic in
  `openWorkerDiscoveryGpuLifecycle()`; and any behaviour on GRQ-7.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
