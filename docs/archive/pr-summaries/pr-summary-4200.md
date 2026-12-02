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
latch does not stop a native call already dispatched into the library. Only a
guard inside NEAT-AI-Discovery can refuse that call at wgpu instance creation,
and this repository cannot add one (see Essential Design Decisions).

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
  is one `Int32` cell in a `SharedArrayBuffer`, owned per `WorkerHandlerBase`.
  - `WorkerHandler` posts it only to a real worker, and `WorkerProcessor` adopts
    it.
  - `runBoundedEvolveTeardown` calls `beginTeardown()` before the persist, and
    `terminate()` calls it again.
  - The worker reads it with `Atomics.load`. Once it is set, `loadRustLibrary`
    and the memory-symbol load also refuse to `dlopen` the library.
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
  - Until that guard exists, a call already inside `analyze_parallel` can still
    reach instance creation after teardown has begun.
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
  unchanged. This pass added the workflow validator and the header-comment fix.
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
  - on Linux, `/proc/self/maps` holds no
    `libvulkan`/`libEGL`/`libGL`/`libGLX`/`libLLVM`.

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
    not cover a native call dispatched before teardown.
- **`test/architecture/DiscoveryGpuPolicy.ts`** covers the value table through
  an injected `EnvReader`.
- **`test/ci/DiscoveryGpuOffWorkflow.ts`** checks that the real workflow
  satisfies every invariant: the trigger shape, the draft guard and time bound,
  the 40-hex `DISCOVERY_REV`, the build step's checkout, `test -f` and
  `GITHUB_ENV` export, `NEAT_AI_DISCOVERY_REQUIRE_LIB: "1"`, and the three test
  files. For each invariant, a clone of the real file with only that invariant
  broken yields exactly one problem naming it.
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
  `test/architecture/DiscoveryGpuOffProcess.ts::DiscoveryGpuOff: the probe reports the GPU unavailable and names the variable`,
  `.github/workflows/discovery-gpu-off.yml`,
  `test/ci/DiscoveryGpuOffWorkflow.ts` — reviewer: met — reason: I departed from
  the reviewer's `met` because:
  - the "discovery pass" is one `analyzeParallel` call, not a full
    `discoveryDir`/evolve pass;
  - the lane has not run on GitHub Actions yet;
  - on a GPU-less runner the maps check passes even without the guard.
- **partial** — No GPU/driver initialisation can start on a worker thread after
  teardown has begun (the path from GRQ #4126/#4489) — evidence:
  `test/architecture/DiscoveryTeardownLatch.ts`,
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts` —
  reviewer: partial — reason: the latch refuses only new Discovery calls started
  from JavaScript. Two gaps remain:
  - a native call already inside `analyze_parallel` can still reach wgpu
    instance creation in the grace period, and only a guard in
    stSoftwareAU/NEAT-AI-Discovery (`create_wgpu_instance_safely`) can stop it;
    that repository is undeclared, so this run cannot push there;
  - the test parks the worker in JavaScript, not in native code.
- **missing** — Closing evidence: a quoted `location`/`EvolveApp` line from a
  later GRQ-7 pass that finishes with no `MESA_` banner in stderr and no
  `oom-location-*-134.txt` — reviewer: missing — reason: this needs a production
  GRQ-7 pass after this change ships; it cannot be produced from this container.
- **unrequested** — Extra values for the variable (`on`/`auto`/`1`/`true`/`yes`,
  and `0`/`false`/`no`/`none`/`disabled`) with fail-closed parsing — reviewer:
  unrequested — reason: GRQ exports `off`, and fail-closed handling stops a typo
  from bringing the GPU back on a CPU-only host.
- **unrequested** — `getGpuBackendInfo()` returns early with a reason naming the
  variable, and the new `GPU disabled: …` info log — reviewer: unrequested —
  reason: the reported backend state should match the refusal.
- **unrequested** — The doc updates (`docs/GPU_ACCELERATION.md`,
  `docs/troubleshooting/DISCOVERY.md`, `docs/DISCOVERY_ARCHITECTURE.md`,
  `mod.ts`, `CHANGELOG.md`) and the `docs/cspell.json` words `GLSL`,
  `libvulkan`, `sigabrt` — reviewer: unrequested — reason: the docs describe the
  new behaviour, and the words let the spell-check gate accept them.
- **unrequested** — `deno.json` version 7.1.43 → 7.1.44 — reviewer: unrequested
  — reason: the worker's auto-increment commit on the carried-over branch.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — a workflow invariant was documented but not validated. The
  lane's pull_request trigger, the pinned Discovery build,
  `NEAT_AI_DISCOVERY_REQUIRE_LIB=1` and the three test files were described as
  load-bearing, but no `test/ci/` check covered them — evidence:
  `.github/workflows/discovery-gpu-off.yml:60` — reason: fixed in this diff
  (`test/ci/DiscoveryGpuOffWorkflow.ts` adds a positive case and a negative case
  per invariant).
- **clean** — The repository has no `CODING-STANDARDS.md`. The reviewer checked
  `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`. Areas checked:
  - every named test exists;
  - no permissive stubs (a real, pinned cdylib);
  - no `Deno.env.set`/`delete` and no timing APIs in tests;
  - "what, not how" tests;
  - logging through `getLogger()` only, with no `@std/log`;
  - no TypeScript fallback;
  - Australian English and NEAT-AI terminology;
  - the UUID, semantic-version and synapse-identity invariants are untouched.

  No existing test's expectation is changed. Optional notes:
  - the `DiscoveryGpuOffProcess.ts` header comment about helper files was
    inaccurate (reworded in this diff);
  - `DiscoveryGpuPolicy.ts` imports `EnvReader` from
    `@workers/WorkerHeapBudget.ts`;
  - the cspell additions are not in alphabetical order.

## Test Plan

- **Added** `test/architecture/DiscoveryGpuPolicy.ts`,
  `test/architecture/DiscoveryGpuOffProcess.ts`,
  `test/architecture/DiscoveryTeardownLatch.ts`,
  `test/architecture/_discoveryGpuLibs.ts` (the matcher helper) and
  `test/ci/DiscoveryGpuOffWorkflow.ts`. No pre-existing test was edited.
- **Issue and teardown suites on the final head (no Discovery library):**
  `deno test -A --parallel` over `test/ci/DiscoveryGpuOffWorkflow.ts`, the three
  `test/architecture/Discovery*` files,
  `test/creature/BoundedEvolveTeardown.ts`,
  `test/creature/ProcessExitsAfterWedgedWorker.ts` and
  `test/creature/EvolveDirStuckChildDeadline.ts`. Result: 56 passed, 0 failed, 1
  ignored. The ignored case is the require-library case, which runs only in the
  lane.
- **The validator bites:** with `NEAT_AI_DISCOVERY_REQUIRE_LIB: "0"` temporarily
  in the workflow, the validator's real-file case failed. The workflow was then
  restored, and `git diff --exit-code` on it was clean.
- **Earlier run, real library** (NEAT-AI-Discovery `08f1f513`,
  `NEAT_AI_DISCOVERY_REQUIRE_LIB=1`), same three Discovery files: 22 passed.
  - With `discoveryGpuRefusalReason()` forced to `undefined`, the probe case saw
    `no usable GPU detected` instead of the variable.
  - In the same forced state, the analysis case saw the library's own input
    error instead of the refusal.
  - With `NEAT_AI_DISCOVERY_REQUIRE_LIB=1` and no library installed, the
    require-library case fails.
- **Gate:** `./quality.sh --skip-tests < /dev/null` on this head passed (exit
  0): format, lint, bash syntax, type-check, Discovery verification (skipped, no
  library) and the WASM sync. The full `./quality.sh` test lane was not run. Its
  pre-flight stops with "Native rust_scorer is required … not found", because
  `rust_scorer` is not on PATH in this container.
  <!-- vibe-quality-gate-skipped reason="full ./quality.sh test lane needs rust_scorer, absent from this container; --skip-tests gate and the targeted suites passed" -->
- **Not verified here:** the new workflow on GitHub Actions, the behaviour of a
  native call dispatched before teardown, and any behaviour on GRQ-7.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
