# PR summary — Issue #4200

## Summary

NEAT-AI now honours `NEAT_AI_DISCOVERY_GPU=off` itself. When the variable
disables the GPU, NEAT-AI never calls the Discovery library's
`check_gpu_available` or `analyze_parallel` symbols. Those two symbols are the
only path from NEAT-AI into the library's wgpu instance, which is what loads
Vulkan/Mesa/libLLVM into the process on a CPU-only host.

Once a worker's teardown has begun, that worker also refuses to start a GPU
probe, a native analysis pass or a fresh Discovery library load, whatever the
variable says. Its parent flips a shared-memory latch at the start of the
bounded evolve teardown (before the persist) and again in `terminate()`. The
latch does not stop a native call already dispatched into the library, so the
same shared buffer also counts the native calls a worker has in flight. After
the persist and before any `terminate()`, the bounded teardown waits, on its
existing step budget, for that count to reach zero. Only a guard inside
NEAT-AI-Discovery can refuse a call that outlives the budget at wgpu instance
creation, and this repository cannot add one (see Essential Design Decisions).

A worker that skips a discovery request because its teardown has begun now logs
`Discovery skipped: worker teardown has begun …` instead of blaming a missing
library.

A new `Discovery GPU-off regression` workflow runs the GPU-off and teardown
tests against a real Discovery cdylib built at a pinned commit. A validator,
`test/ci/DiscoveryGpuOffWorkflow.ts`, pins the workflow's load-bearing settings
with positive and negative cases. The GRQ-7 closing evidence needs a production
pass. Criteria 1 and 2 are partial and criterion 3 is missing (see Acceptance
Criteria). Part of #4200.

## Spec

### Intent and Rationale

- GRQ-7 exports `NEAT_AI_DISCOVERY_GPU=off`, but nothing in this process read
  it. NEAT-AI-Discovery's `Develop` (`f265853`) has no reader either: a search
  for the exact name finds only `NEAT_AI_DISCOVERY_GPU_*` tuning variables. Its
  `create_wgpu_instance_safely` (`src/analysis/gpu/device.rs:185`) builds a
  Vulkan instance on every probe and every analysis pass.
- The fix sits on NEAT-AI's side of the FFI boundary. This repository owns that
  boundary, and the gate there works whatever Discovery build a host has
  installed.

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
  - An unrecognised value fails closed (treated as off).
  - The refusal returns the same `{ success: false, error }` shape as the
    existing "GPU adapter not available" refusal.
- **The teardown latch**
  (`src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts`)
  is two `Int32` cells in a `SharedArrayBuffer` (the teardown state, then the
  count of native calls in flight), owned per `WorkerHandlerBase`.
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
- **Native calls in flight are awaited before terminate.** A review found that
  the latch cannot reach an `analyze_parallel` call already dispatched, which
  creates its own wgpu instance. Earlier passes left that to the library. This
  pass closes what this repository can close:
  - `analyzeParallel` and the GPU probe register the call with
    `enterDiscoveryNativeCall()` before the FFI call and release it in a
    `finally`. The register step increments the count and _then_ re-reads the
    latch, and the parent sets the latch and _then_ reads the count, so each
    call is either refused or seen by the parent's wait.
  - `runBoundedEvolveTeardown` runs the wait as step 1b, after the persist (so
    it can never cost the checkpoint) and before `terminate()`. All workers wait
    concurrently on one `budgetMS` (5 s by default), so teardown is delayed by
    at most one budget. `TerminableWorker.awaitNativeIdle` is optional; a worker
    without it is only terminated, as before.
  - A call that outlives the budget is named in a warning and its worker is
    terminated anyway. Refusing instance creation for that call still needs the
    guard below.
- **Undeclared repository.** NEAT-AI-Discovery is not declared in any NEAT-AI
  manifest (`deno.json` has no entry for it). Under the undeclared-repo rule, no
  branch was pushed there and no cross-repo PR was declared.
  - The library-side guard would make the library read the variable and refuse
    to start GPU work during teardown. It belongs in
    stSoftwareAU/NEAT-AI-Discovery, at
    `src/analysis/gpu/device.rs::create_wgpu_instance_safely`.
  - No open Discovery issue tracks it. A search of that repository for the
    variable and for wgpu/teardown/CPU-only/Mesa found none.
  - An operator can file it there with the worker's `route-issue` command.
  - Until that guard exists, a call already inside `analyze_parallel` that
    outlives the teardown budget can still reach instance creation after
    teardown has begun. A call that returns within the budget is waited for, so
    it does not.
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
  - `origin/Develop` is still `f66caa57`, so no new commit needs checking.
  - The GRQ paths the issue names are in the GRQ repository.
- **Restart.** This branch restarts the work of the closed PR #4201. That PR was
  closed after its feedback lane stalled on the native in-flight finding, which
  needs the library-side guard above. Its branch sat directly on
  `Develop@f66caa57`, so its commits were fast-forwarded onto this branch
  unchanged. The previous pass added the workflow validator and the
  header-comment fix. This pass added the real-worker teardown test, the full
  discovery pass in the GPU-off test and the teardown skip message. The latest
  pass replaced the workflow validator's shell-text assertions with declarative
  checks and added the native-in-flight wait with its tests.
- **Issue claim about Discovery #2025.** The issue says the variable is
  "honoured only from NEAT-AI-Discovery #2025 onward". In fact
  stSoftwareAU/NEAT-AI-Discovery#2025 is a closed documentation issue, and no
  Discovery code reads the variable.
- **Driver mapping on the runner.** The Linux runner has no usable GPU, so the
  real library maps no GPU driver there even without the guard (observed in an
  earlier run). The `/proc/self/maps` check therefore does not discriminate on
  the runner; the refusal assertions do.

## Evidence

Backend-only change; no UI files touched.

```mermaid
flowchart TD
    T[runBoundedEvolveTeardown start / WorkerHandler.terminate] --> L[(per-worker SharedArrayBuffer latch)]
    A[isRustDiscoveryEnabled / getGpuBackendInfo / analyzeParallel] --> B{discoveryGpuRefusalReason}
    L --> B
    B -- "teardown begun" --> C2["refusal naming teardown; no library load"]
    B -- "NEAT_AI_DISCOVERY_GPU=off or unrecognised" --> C["{ available: false, reason } / { success: false, error } naming the variable"]
    B -- "unset / on / auto" --> D[check_gpu_available / analyze_parallel FFI → wgpu instance]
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
    small dataset completes with no structural proposal. With the real library
    the pass records, every `analyze_parallel` call is refused naming the
    variable, and only squash candidates (a separate analysis) come back;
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
  - The worker is parked in JavaScript, not inside a native call, so this does
    not cover a native call dispatched before teardown. The next file does.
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
    paths use, not a real `analyze_parallel`: no test here observes the native
    wgpu instance itself.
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
  an injected `EnvReader`.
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
  `test/architecture/DiscoveryTeardownLatch.ts`,
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts` —
  reviewer: partial — reason: once teardown begins, the latch now reaches a real
  worker through `WorkerHandler`'s init request and `WorkerProcessor`'s adopt,
  and refuses new probes, analysis passes and library loads started from
  JavaScript. Two gaps remain:
  - an `analyze_parallel` call already in native code that outlives the teardown
    budget (5 s by default) still creates its own wgpu instance in the grace
    period. Only a guard in stSoftwareAU/NEAT-AI-Discovery
    (`create_wgpu_instance_safely`) can stop it, and that repository is
    undeclared, so this run cannot push there. A call that returns within the
    budget is now waited for before `terminate()`;
  - the in-flight tests use a stand-in registered through the production
    function, not a real native `analyze_parallel`, so no test observes the
    native instance creation.
- **missing** — Closing evidence: a quoted `location`/`EvolveApp` line from a
  later GRQ-7 pass that finishes with no `MESA_` banner in stderr and no
  `oom-location-*-134.txt` — reviewer: missing — reason: this needs a production
  GRQ-7 pass after this change ships; it cannot be produced from this container.
- **unrequested** — Extra values for the variable (`on`/`auto`/`1`/`true`/`yes`,
  and `0`/`false`/`no`/`none`/`disabled`), fail-closed parsing, and a raw value
  echoed truncated to 32 characters — reviewer: unrequested — reason: GRQ
  exports `off`, and fail-closed handling stops a typo from bringing the GPU
  back on a CPU-only host.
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
  reviewer: unrequested — reason: the docs describe the new behaviour, the
  handover note records an interrupted run, and the words let the spell-check
  gate accept the new terms.
- **unrequested** — `deno.json` version 7.1.43 → 7.1.44 — reviewer: unrequested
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
- **clean** — This pass's reviewer found no violations in the whole diff. The
  repository has no `CODING-STANDARDS.md`; the reviewer checked `AGENTS.md` and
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
    `gpu_lifecycle_closed`, the kind a refused GPU call reports once teardown
    has begun.
  - Covering paths:
    `test/ErrorGuidedStructuralEvolution/RustDiscoveryErrorKind.ts::errorKind mirror carries Discovery's snake_case wire spellings`,
    and `test/architecture/DiscoveryTeardownLatch.ts`, which asserts a refused
    call returns `gpu_lifecycle_closed`.
- **Real library, this pass:** NEAT-AI-Discovery built at `08f1f513`
  (`/tmp/disc-build`), with `NEAT_AI_DISCOVERY_REQUIRE_LIB=1`, over the four
  Discovery files and the workflow validator: 32 passed, 0 failed.
  - With `discoveryGpuRefusalReason()` forced to ignore the variable, the probe
    and `analyzeParallel` cases fail. The full-pass and maps cases still pass on
    this GPU-less host, so they do not bite here.
  - With the adopt call removed from `WorkerProcessor`, the worker-init teardown
    case fails.
- **No library:** with the adopt call removed, or with the init field set to
  `undefined` in `WorkerHandler`, the worker-init teardown case fails. With the
  code restored, the issue and teardown suites pass on the final head:
  `deno test -A --parallel` over `test/ci/DiscoveryGpuOffWorkflow.ts`, the
  `test/architecture/Discovery*` files,
  `test/creature/BoundedEvolveTeardown.ts`,
  `test/creature/ProcessExitsAfterWedgedWorker.ts`,
  `test/creature/EvolveDirStuckChildDeadline.ts` and
  `test/multithreading/WorkerHandler.ts` gave 72 passed, 0 failed, 1 ignored
  (the count includes the new `DiscoveryTeardownNativeInFlight.ts`, which the
  `Discovery*` glob picks up). The ignored case is the require-library case,
  which runs only in the lane.
- **DataRecorder suites:** the tests that import
  `recordDirectory`/`DataRecorder` pass one at a time. Under `--parallel`, one
  to three timing-sensitive cases (`DiscoverAnalysisChunking`,
  `AnalysisLoopHeapGuard`, `DiscoverAnalysisStallWarmup`) fail intermittently.
  The same flakes occur at the previous head with this pass's `DataRecorder.ts`
  change reverted.
- **The in-flight wait bites:** with the wait step removed from
  `runBoundedEvolveTeardown`, the ordering case in
  `DiscoveryTeardownNativeInFlight.ts` fails and the other six pass.
- **The validator bites:** with `NEAT_AI_DISCOVERY_REQUIRE_LIB: "0"` temporarily
  in the workflow, the validator's real-file case failed (previous pass).
- **Gate:** the previous head passed `./quality.sh --skip-tests < /dev/null`.
  The full `./quality.sh` test lane needs `rust_scorer`, which is not on PATH in
  this container; the worker re-runs the gate on this head.
  <!-- vibe-quality-gate-skipped reason="full ./quality.sh test lane needs rust_scorer, absent from this container; targeted suites passed" -->
- **Not verified here:** the workflow on GitHub Actions, a lane with a software
  Vulkan stack, the behaviour of a native call dispatched before teardown, and
  any behaviour on GRQ-7. The in-flight wait is tested with a stand-in
  registration, not a real `analyze_parallel` call.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
