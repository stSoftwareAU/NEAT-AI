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
(before the persist) and again in `terminate()`. A native call already
dispatched into the library is not stopped by that latch: only a guard inside
NEAT-AI-Discovery can refuse it at wgpu instance creation, and NEAT-AI cannot
add one (see Essential Design Decisions). A new `Discovery GPU-off regression`
workflow runs the GPU-off and teardown tests against a real, pinned Discovery
cdylib. The GRQ-7 closing evidence needs a production pass. All three criteria
stay open (see Acceptance Criteria). Part of #4200.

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
- The tests assert outcomes, not which FFI symbols were called: the returned
  probe and analysis results, and the GPU driver libraries mapped in
  `/proc/self/maps` (`test/architecture/_discoveryGpuLibs.ts` owns that
  matcher). An earlier iteration installed a recording stand-in library through
  an exported test hook, and asserted on the recorded calls. Both are removed,
  so nothing in `src/` exists only for a test.
- The regression lane is `.github/workflows/discovery-gpu-off.yml`. It builds
  NEAT-AI-Discovery at a pinned commit, sets `NEAT_AI_DISCOVERY_LIB_PATH` and
  `NEAT_AI_DISCOVERY_REQUIRE_LIB=1`, and runs the three Discovery test files.
  With the flag set, a library that is missing or does not load fails the job,
  so the refusal and maps checks cannot pass against nothing. The coverage
  shards still do not build the library.
- NEAT-AI-Discovery is not declared in any NEAT-AI manifest (`deno.json` has no
  entry; `quality.sh` only checks out a sibling directory). Under the
  undeclared-repo rule, no branch was pushed there. The library-side guard,
  which makes the library itself read the variable and refuse to start GPU work
  during teardown, belongs in stSoftwareAU/NEAT-AI-Discovery
  (`src/analysis/gpu/device.rs::create_wgpu_instance_safely`). Until then, a
  call already dispatched into `analyze_parallel` can reach that instance
  creation after teardown has begun. The latch is a JavaScript-side check and
  cannot reach it; this is stated in `docs/GPU_ACCELERATION.md` and the latch's
  module doc.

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
  therefore exercises the probe refusal without a real library. Even with the
  real library on the Linux runner, no GPU driver is mapped without the guard
  (observed locally), so the `/proc/self/maps` check does not discriminate; the
  refusal assertions do.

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
  process with a cleared environment, `NEAT_AI_DISCOVERY_GPU=off` and
  `NEAT_SCORER_GPU=off`. It asserts the probe reason names the variable, that
  `analyzeParallel({ requireGpu: false })` is refused naming the variable when
  the library loads, and on Linux that `/proc/self/maps` holds no
  `libvulkan`/`libEGL`/`libGL`/`libGLX`/`libLLVM`. A positive control maps a
  copy of `libm` named `libvulkan.so.1` into the test process and asserts the
  matcher sees it; another case runs the matcher over a fabricated maps file
  with libraries it must and must not match. The unset control asserts the
  reason does not blame the variable. With `NEAT_AI_DISCOVERY_REQUIRE_LIB=1`, an
  extra case fails when the library did not load.
- `test/architecture/DiscoveryTeardownLatch.ts` runs a real worker thread. The
  worker adopts the latch, loads the Discovery library when one is installed,
  and blocks in `Atomics.wait`. The test runs `runBoundedEvolveTeardown`; while
  it persists, which is after teardown has begun and before `terminate()`, the
  worker is released. Three cases then retry the entry points and report what
  each returned, plus the GPU driver libraries mapped before and after: library
  loaded before teardown (probe, backend info and analysis each refused naming
  teardown); a GPU probe already run before teardown (the probe and the analysis
  are refused again); and a pass that was already past `analyzeParallel`'s first
  check, parked inside `JSON.stringify` of its input while teardown begins,
  which reaches the second check just before the native call. In the lane
  (`NEAT_AI_DISCOVERY_REQUIRE_LIB=1`) the worker must have loaded the library,
  so an analysis refusal naming teardown is asserted non-null; without a library
  `analyzeParallel` returns null and only the probe and info refusals are
  checked. Unit cases cover the latch, and show that
  `WorkerHandlerBase.terminate()` and `beginTeardown()` flip the buffer the
  worker obeys. The worker is parked in JavaScript, not inside a native call, so
  this does not cover a native call dispatched before teardown.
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
  with the real library built by the new lane (the probe reported
  `no usable GPU detected`, not the variable) and passing after the fix. The
  SIGABRT itself needs GRQ-7's Mesa/LLVM stack and the Discovery cdylib, neither
  of which is in this container.
- **regression test** —
  `test/architecture/DiscoveryGpuOffProcess.ts::DiscoveryGpuOff: the probe reports the GPU unavailable and names the variable`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — With `NEAT_AI_DISCOVERY_GPU=off` (and `NEAT_SCORER_GPU=off`), no
  wgpu instance is created and no Vulkan/EGL/Mesa library is mapped into the
  process — evidence:
  `test/architecture/DiscoveryGpuOffProcess.ts::DiscoveryGpuOff: the probe reports the GPU unavailable and names the variable`,
  `::DiscoveryGpuOff: analyzeParallel refuses the native pass even with requireGpu false`,
  `::DiscoveryGpuOff: no GPU driver library is mapped on Linux`,
  `.github/workflows/discovery-gpu-off.yml` — reason: the lane runs them against
  a real Discovery library, but the Linux runner has no usable GPU, so the real
  probe maps no driver even without the guard (observed locally). The
  discriminating checks are the refusal assertions. The "pass" is one
  `analyzeParallel` call, not a full `discoveryDir`/evolve pass. The lane has
  not run on GitHub yet.
- **partial** — No GPU/driver initialisation can start on a worker thread after
  teardown has begun (the path from GRQ #4126/#4489) — evidence:
  `test/architecture/DiscoveryTeardownLatch.ts::Teardown: a worker still running when teardown begins starts no GPU probe, analysis or library load`,
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts` —
  reason: the latch refuses new JavaScript-initiated Discovery calls only. A
  native call already inside `analyze_parallel` can still reach wgpu instance
  creation in the grace period, and only a guard in NEAT-AI-Discovery can stop
  it. Non-Discovery native loads are not latched.
- **missing** — Closing evidence: a quoted `location`/`EvolveApp` line from a
  later GRQ-7 pass that finishes with no `MESA_` banner in stderr and no
  `oom-location-*-134.txt` — reviewer: missing — reason: this needs a production
  GRQ-7 pass after this change ships; it cannot be produced from this container.
- **unrequested** — The value vocabulary (`on`/`auto`/`1`/`true`/`yes`,
  `off`/`0`/`false`/`no`/`none`/`disabled`) with fail-closed parsing — reviewer:
  unrequested — reason: GRQ exports `off`. The other spellings and fail-closed
  handling stop a typo from bringing the GPU back on a CPU-only host.
- **unrequested** — The `.github/workflows/discovery-gpu-off.yml` lane and its
  `NEAT_AI_DISCOVERY_REQUIRE_LIB` switch — reviewer: unrequested — reason: CI
  never built the Discovery library, so the issue's Linux regression could not
  run there.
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
  untouched; small focused modules; no test-only hook remains in `src/`; the
  worker script is written outside `test/` and removed. Non-blocking notes it
  raised: an unreadable environment allows the GPU while an unrecognised value
  disables it (documented and tested), and `getGpuBackendInfo()` can return a
  cached `available: true` after teardown began (harmless, because
  `analyzeParallel` re-checks).

## Test Plan

- Added `test/architecture/DiscoveryGpuPolicy.ts`,
  `test/architecture/DiscoveryGpuOffProcess.ts`,
  `test/architecture/DiscoveryTeardownLatch.ts` and the matcher helper
  `test/architecture/_discoveryGpuLibs.ts`. No pre-existing test was edited.
- Default run, no Discovery library:
  `deno test -A --preload test/_preload.ts test/architecture/DiscoveryTeardownLatch.ts test/architecture/DiscoveryGpuOffProcess.ts test/architecture/DiscoveryGpuPolicy.ts`:
  21 passed, 0 failed, 1 ignored (the require-library case).
- Lane run, real library built from NEAT-AI-Discovery `08f1f513` into a scratch
  target directory, with `NEAT_AI_DISCOVERY_REQUIRE_LIB=1` and
  `NEAT_AI_DISCOVERY_LIB_PATH` set, same three files: 22 passed, 0 failed.
- Late check: with the second `discoveryGpuRefusalReason()` call in
  `analyzeParallel` (just before the native call) disabled, the lane run of
  `DiscoveryTeardownLatch.ts` did not finish and was killed by the 900 s
  timeout, so it did not go green; which case hung was not identified. The check
  was restored afterwards.
- Red against the unfixed guard, real library: an earlier iteration of the
  tests, with `discoveryGpuRefusalReason()` temporarily returning `undefined`,
  failed 3 cases (10 passed): the probe case saw `no usable GPU detected`
  instead of the variable, and the `analyzeParallel` case saw the library's own
  `missing field parquetFile` input error instead of a refusal naming the
  variable. Its teardown case saw `Rust library not loaded` because that worker
  never loaded the library, which is why the teardown test now loads it first.
  With the current teardown test, the same temporary change made the lane run of
  `DiscoveryTeardownLatch.ts` and `DiscoveryGpuOffProcess.ts` hang until a 150 s
  timeout killed it, so it did not go green; the cases that hung were not
  identified. The guard was restored afterwards.
- `NEAT_AI_DISCOVERY_REQUIRE_LIB=1` with no library: the require-library case
  fails (6 passed, 1 failed), so a lane without the library cannot go green.
- `NEAT_SCORER_GPU=off deno test -A --parallel test/ErrorGuidedStructuralEvolution/*.ts test/discovery/CpuOnlyDiscoveryIntegration.ts`:
  334 passed, 0 failed, 31 ignored.
- `deno fmt --check`, `deno lint` and `deno check` on the changed source and
  test files, and `actionlint` on the new workflow: passed. The full
  `./quality.sh` was not run in this pass.
  <!-- vibe-quality-gate-skipped reason="full ./quality.sh not run in the review-fix pass; targeted fmt, lint, check and tests passed" -->
- Not verified here: the new workflow on GitHub Actions (it was written from
  `native-backprop.yml` and passes `actionlint`; the Discovery build ran
  locally), the behaviour of a native call dispatched before teardown, and any
  behaviour on GRQ-7.
