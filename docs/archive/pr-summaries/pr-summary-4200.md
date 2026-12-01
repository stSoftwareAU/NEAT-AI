# PR summary — Issue #4200

## Summary

NEAT-AI now honours `NEAT_AI_DISCOVERY_GPU=off` itself. When the variable
disables the GPU, NEAT-AI never calls the Discovery library's
`check_gpu_available` or `analyze_parallel` symbols. Those two symbols are the
only path from NEAT-AI into the library's wgpu instance, which is what loads
Vulkan/Mesa/libLLVM into the process on a CPU-only host. Once a worker's
teardown has begun, that worker also refuses to start a GPU probe, a native
analysis pass or a fresh Discovery library load, whatever the variable says. Its
parent flips a shared-memory latch at the start of the bounded evolve teardown
(before the persist) and again in `terminate()`. Native work already running
inside the library is not interrupted, the `/proc/self/maps` check has no
Discovery cdylib to bite on in CI, and the GRQ-7 closing evidence needs a
production pass, so all three criteria stay open (see Acceptance Criteria). Part
of #4200.

## Spec

### Intent and Rationale

- GRQ-7 exports `NEAT_AI_DISCOVERY_GPU=off`, but nothing in this process read
  it. NEAT-AI-Discovery's default branch (`f265853c`) has no reader either: the
  only mention outside docs is the doc-parity test
  `tests/issue_2096_config_doc_parity.rs`. Its `create_wgpu_instance_safely`
  (`src/analysis/gpu/device.rs:185`) builds a Vulkan instance on every probe and
  analysis pass.
- The fix sits on NEAT-AI's side of the FFI boundary. That boundary is the code
  this repository owns, and the gate then works whatever Discovery build the
  host has installed.

### Essential Design Decisions

- There is one owner of the rule: `discoveryGpuRefusalReason()` in
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts`. It
  checks the teardown latch first, then the variable
  (`discoveryGpuDisabledReason()`). It is called by `isRustGpuAvailable()`,
  `getGpuBackendInfo()` and `analyzeParallel()`, which checks again just before
  the FFI call. The check runs before the library load in the probe paths, and
  before the `requireGpu` guard in `analyzeParallel`, so `requireGpu: false`
  cannot bypass it.
- An unrecognised value fails closed (treated as off), so a typo on a GPU-off
  host cannot bring the GPU back. An environment the process cannot read (no
  `--allow-env`) leaves behaviour unchanged, because the variable cannot be
  honoured.
- The refusal returns the same `{ success: false, error }` shape as the existing
  "GPU adapter not available" refusal, so `RustAnalysisCache` logs it and skips
  it in the same way. The other Discovery symbols (recording, reading/merging
  records, focus ranking, version, memory, cancel) do not reach the library's
  GPU analysis code and still run.
- The teardown latch
  (`src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts`)
  is one `Int32` cell in a `SharedArrayBuffer`. Each `WorkerHandlerBase` owns
  one. `WorkerHandler` posts the buffer at init, but only to a real worker,
  never a direct one, so the parent isolate is never bound to it.
  `WorkerProcessor` adopts it. `runBoundedEvolveTeardown` calls
  `beginTeardown()` on every worker before the persist, and `terminate()` calls
  it again. The worker reads it with `Atomics.load`, so the refusal applies even
  while the worker's event loop is busy. Each worker has its own latch, so a
  later run in the same process is never refused. Once the latch is set,
  `loadRustLibrary` and the memory-symbol load also refuse to `dlopen` the
  library.
- The library's process-wide `cancel_analysis_memory_pressure` was deliberately
  not called at teardown. Whether its flag stays set for later analyses in the
  same process is not documented on this side of the FFI, and calling it from
  the main thread can itself load the library. Stopping native work already in
  flight is therefore left to NEAT-AI-Discovery.
- `__setRustDiscoveryLibraryForTests` (a `__set…ForTests` hook like
  `__installNativeBackpropLibraryForTests`, not exported from `mod.ts`) installs
  a recording stand-in library. CI has no Discovery cdylib, so this stand-in is
  how the tests show which FFI symbols are reached.
- NEAT-AI-Discovery is not declared in any NEAT-AI manifest (`deno.json` has no
  entry; `quality.sh` only checks out a sibling directory). Under the
  undeclared-repo rule, no branch was pushed there. The library-side guard,
  which makes the library itself read the variable and refuse to start GPU work
  during teardown, belongs in stSoftwareAU/NEAT-AI-Discovery
  (`src/analysis/gpu/device.rs::create_wgpu_instance_safely`).

### Undiscoverable Facts

- `Intent revalidation: unverified — reviewed Develop@f66caa577f4d — since 2026-12-01T03:05:08Z (issue opened)`.
  Classification: **actionable**. The worker's check was unverified, so I ran
  `gh api "repos/stSoftwareAU/NEAT-AI/commits?sha=Develop&since=2026-12-01T03:05:08Z&path=<file>"`
  for `INTENT.md`, `RustDiscoveryLibrary.ts`, `RustDiscoveryOperations.ts` and
  `BoundedEvolveTeardown.ts`. Each returned 0 commits. The GRQ paths the issue
  names live in the GRQ repository, not this one.
- The issue says the variable is "honoured only from NEAT-AI-Discovery #2025
  onward". stSoftwareAU/NEAT-AI-Discovery#2025 is a closed documentation issue
  ("map the detectors … onto the published research"), and no Discovery code
  reads the variable. So any Discovery build creates a wgpu instance when
  NEAT-AI probes.
- The Discovery cdylib is not installed in this container. The process test
  therefore exercises the probe refusal without a real library, and the native
  `/proc/self/maps` check only has teeth where the library is present.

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

- `test/architecture/DiscoveryGpuOffProcess.ts` runs the real
  `RustDiscoveryLibrary.ts` / `RustDiscoveryOperations.ts` path in a child
  process with a cleared environment and `NEAT_AI_DISCOVERY_GPU=off`. It asserts
  the reason names the variable, that `analyzeParallel` is refused before the
  FFI call (when the library loads), and on Linux that `/proc/self/maps` holds
  no `libvulkan`/`libEGL`/`libGL`/`libGLX`/`libLLVM`. The control runs with the
  variable unset and asserts the reason does not blame the variable. The GPU-off
  child also runs with `NEAT_SCORER_GPU=off`. It installs a recording stand-in
  library and asserts that the probe and an `analyzeParallel` pass call neither
  `check_gpu_available` nor `analyze_parallel`. The unset control asserts the
  probe does reach `check_gpu_available`.
- `test/architecture/DiscoveryTeardownLatch.ts` runs a real worker thread. The
  worker adopts the latch and probes through a recording library (control: the
  probe is seen), then blocks in `Atomics.wait`. The test runs
  `runBoundedEvolveTeardown`; while it persists, which is after teardown has
  begun and before `terminate()`, the worker is released. It retries every entry
  point and reports: no library load, no symbol called, and a probe, backend
  info and analysis refusal that each name teardown. Unit cases cover the latch,
  and show that `WorkerHandlerBase.terminate()` and `beginTeardown()` flip the
  buffer the worker obeys.
- `test/architecture/DiscoveryGpuPolicy.ts` covers the value table through an
  injected `EnvReader`: off values, on values, unset/blank, fail-closed for
  unrecognised values with a truncated echo, and an unreadable environment.
- Issue numbers added as provenance: #4200 — "SIGABRT on a GPU-off Linux host:
  Mesa gets loaded in-process anyway …" (this issue).

## Reproduction

- **symptom** — with `NEAT_AI_DISCOVERY_GPU=off` exported, NEAT-AI still probed
  and ran the GPU, so Mesa loaded in-process
  (`*** MESA_GLSL_CACHE_DISABLE is
  deprecated …` ×6) and the process aborted
  with `: CommandLine Error: Option 'use-dbg-addr' registered more than once!`
- **status** — `partial` — reason: the regression test was observed failing
  against the base-branch `RustDiscoveryLibrary.ts`/`RustDiscoveryOperations.ts`
  (the probe reported `Rust library not loaded`, not the variable) and passing
  after the fix. The SIGABRT itself needs GRQ-7's Mesa/LLVM stack and the
  Discovery cdylib, neither of which is in this container.
- **regression test** —
  `test/architecture/DiscoveryGpuOffProcess.ts::DiscoveryGpuOff: the probe reports the GPU unavailable and names the variable`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — With `NEAT_AI_DISCOVERY_GPU=off` (and `NEAT_SCORER_GPU=off`), no
  wgpu instance is created and no Vulkan/EGL/Mesa library is mapped into the
  process — evidence:
  `test/architecture/DiscoveryGpuOffProcess.ts::DiscoveryGpuOff: a discovery probe and analysis pass never call a GPU-creating symbol`,
  `::DiscoveryGpuOff: no GPU driver library is mapped on Linux` — reviewer:
  partial — reason: the recording stand-in proves the GPU-creating symbols are
  never called. But CI never builds the Discovery cdylib, so the
  `/proc/self/maps` check holds trivially there and has no positive control. The
  "pass" is a single `analyzeParallel` call, not a real `discoveryDir`/evolve
  pass.
- **partial** — No GPU/driver initialisation can start on a worker thread after
  teardown has begun (the path from GRQ #4126/#4489) — evidence:
  `test/architecture/DiscoveryTeardownLatch.ts::Teardown: a worker still running when teardown begins starts no GPU probe, analysis or library load`,
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts` —
  reviewer: partial — reason: the latch refuses only new JS-initiated Discovery
  calls. Native work already inside `analyze_parallel` (the GRQ-7 shape) can
  still create a wgpu device in the grace period, and
  `cancel_analysis_memory_pressure` is not called at teardown. The test worker
  is parked in `Atomics.wait`, not in native code, and is released before
  `terminate()`. Non-Discovery native loads are not latched.
- **missing** — Closing evidence: a quoted `location`/`EvolveApp` line from a
  later GRQ-7 pass that finishes with no `MESA_` banner in stderr and no
  `oom-location-*-134.txt` — reviewer: missing — reason: this needs a production
  GRQ-7 pass after this change ships; it cannot be produced from this container.
- **unrequested** — The value vocabulary (`on`/`auto`/`1`/`true`/`yes`,
  `off`/`0`/`false`/`no`/`none`/`disabled`) with fail-closed parsing — reviewer:
  unrequested — reason: GRQ exports `off`. The other spellings and fail-closed
  handling stop a typo from bringing the GPU back on a CPU-only host.
- **unrequested** — The exported test hook `__setRustDiscoveryLibraryForTests`
  in `RustDiscoveryLibrary.ts` — reviewer: unrequested — reason: CI has no
  Discovery cdylib, so the tests need a recording stand-in to show which FFI
  symbols are reached. The assertions check FFI symbol calls, which is close to
  a "how" test, but each has a control case.
- **unrequested** — The `GPU disabled: …` info log and the doc updates
  (`docs/GPU_ACCELERATION.md`, `docs/troubleshooting/DISCOVERY.md`,
  `docs/DISCOVERY_ARCHITECTURE.md`, `mod.ts`, `CHANGELOG.md`) — reviewer:
  unrequested — reason: these state the new behaviour, so the probe docs do not
  go on saying the GPU is always probed.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — the bounded-teardown test could leak its worker and temp
  directory when an assertion failed before teardown ran (leak-detection noise)
  — evidence: `test/architecture/DiscoveryTeardownLatch.ts` — reason: fixed in
  this diff (`try/finally` with an idempotent `terminate`).
- **clean** — No other violations. The repository has no `CODING-STANDARDS.md`;
  the reviewer checked `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`. Checked
  areas: no `Deno.env.set`/`delete` in tests (injected reader, or a `clearEnv`
  child process); no timing APIs in tests; logging through `getLogger()`; no
  TypeScript fallback for a core-owned operation; Australian English; NEAT vs
  NEAT-AI wording; UUID, semantic-version and synapse-identity invariants
  untouched; small focused modules; the `__set…ForTests` hook follows the
  existing pattern and is not exported from `mod.ts`; the worker script is
  written outside `test/` and removed. Non-blocking notes it raised: an
  unreadable environment allows the GPU while an unrecognised value disables it
  (documented and tested), and `getGpuBackendInfo()` can return a cached
  `available: true` after teardown began (harmless, because `analyzeParallel`
  re-checks).

## Test Plan

- Added `test/architecture/DiscoveryGpuPolicy.ts` (7 cases),
  `test/architecture/DiscoveryGpuOffProcess.ts` (6 cases) and
  `test/architecture/DiscoveryTeardownLatch.ts` (6 cases, one a real worker
  thread). No pre-existing test was edited.
- `deno test -A test/architecture/DiscoveryTeardownLatch.ts test/architecture/DiscoveryGpuOffProcess.ts test/architecture/DiscoveryGpuPolicy.ts`:
  19 passed on the head. Red-check: with `discoveryGpuRefusalReason()`
  temporarily returning `undefined`, the teardown end-to-end case and two
  GPU-off cases failed: "probe reports … names the variable", and "never call a
  GPU-creating symbol". 3 failed, 9 passed.
- `NEAT_SCORER_GPU=off deno test -A --parallel test/multithreading/*.ts test/ErrorGuidedStructuralEvolution/*.ts test/workers/*.ts test/creature/*Teardown*.ts test/discovery/CpuOnlyDiscoveryIntegration.ts`:
  622 passed, 1 failed, 31 ignored. The failure was
  `AnalysisCacheRelease.ts::releaseCombinedRustAnalysisCache clears the cached chunk result`
  (`NotFound … .discovery/ec18d5a8-…/.discovery.lock`). Another file shares and
  deletes that discovery directory under `--parallel`. The test passed when run
  alone, and it also flaked before this change.
- `deno test -A test/architecture/DiscoveryGpuOffProcess.ts test/architecture/DiscoveryGpuPolicy.ts`:
  passed on the head (11 passed). With base-branch `RustDiscoveryLibrary.ts` and
  `RustDiscoveryOperations.ts` restored, the "probe reports the GPU unavailable
  and names the variable" case failed (1 failed, 3 passed).
- `NEAT_SCORER_GPU=off deno test -A --parallel test/ErrorGuidedStructuralEvolution/*.ts`:
  329 passed, 0 failed, 31 ignored. On an earlier run in the same session,
  `test/ErrorGuidedStructuralEvolution/AnalysisCacheRelease.ts::releaseCombinedRustAnalysisCache clears the cached chunk result`
  failed once under `--parallel`. It passed alone and on the rerun; it injects a
  stub `analyzeParallel` and does not read the variable.
- `test/discovery/CpuOnlyDiscoveryIntegration.ts`: passed.
- `./quality.sh --skip-tests`: passed (format, lint, bash syntax, type-check,
  discovery verification, WASM sync). After this pass, the same lane was re-run
  with `--skip-discovery --skip-wasm`. It caught a `no-slow-types` error on the
  new protected field, fixed with an explicit type, and then passed. The full
  `./quality.sh` stopped at its pre-flight with
  `❌ Native rust_scorer is required (quality.sh default) but was not found.`
  This container has no `rust_scorer` binary, so the full test lane was not run
  here.
  <!-- vibe-quality-gate-skipped reason="test lane needs the rust_scorer binary, absent from this container; quality.sh --skip-tests passed" -->
- Not verified here: the native `check_gpu_available`/`analyze_parallel` refusal
  and `/proc/self/maps` against a real Discovery cdylib, and any behaviour on
  GRQ-7.
