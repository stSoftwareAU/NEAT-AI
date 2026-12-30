# 🔄 CI / quality.sh Troubleshooting

This document covers CI (Continuous Integration) and local quality-gate
failures: the `coverage.yaml` workflow's shard matrix + per-shard retry
strategy, exit-code meanings, and `quality.sh` step-by-step. See the index in
[`../TROUBLESHOOTING.md`](../TROUBLESHOOTING.md) for other categories.

## 📋 Understanding coverage.yaml

The CI workflow (`coverage.yaml`) runs the ~1k-file suite as a **parallel shard
matrix** to cut wall-clock time (Issue #3173). `deno test` has no native
`--shard` flag, so
[`scripts/shard_test_files.ts`](../../scripts/shard_test_files.ts) partitions
the `test/**/*.ts` list across `SHARD_TOTAL` shards itself, and every file runs
on exactly one shard (no gaps, no double-runs).

The split is weighted by **measured cost, not file count** (Issue #4017). Test
cost here is wildly uneven — one `evolve()` suite outweighs hundreds of unit
tests — so balancing file counts left one shard running 7m01 while the cheapest
finished in 1m15. The planner now packs files longest-processing-time-first over
the per-file durations in
[`scripts/test-timings.json`](../../scripts/test-timings.json): the heaviest
file goes to whichever shard is currently cheapest, and so on down. Files with
no positive measurement — a new test, or a fixture module that declares none —
are dealt round-robin **among themselves** so they spread one per shard, and an
unmeasured one is charged the mean recorded duration so the packer reserves room
for it. With no timings file at all the whole plan falls back to round-robin
over the sorted list: shard `s` runs every file whose sorted index `i` satisfies
`i % SHARD_TOTAL === s`.

Slice sizes therefore stop being equal, by design: the shards holding the heavy
suites carry a handful of files each, the cheap shards a few hundred.

> [!NOTE]
> The split is only as good as the file costs allow: no partition of any size
> can finish the stage faster than its single slowest file.
> `test/NEAT/Ratios.ts` used to be that floor at 317.8s — 31% of the whole suite
> — until [#4026](https://github.com/stSoftwareAU/NEAT-AI/issues/4026) thinned
> its training grid and dropped it to seconds. `test/NEAT/Evolve.ts` (131.3s) is
> the floor now. When you make a heavy suite fast, refresh the timings below so
> the planner stops reserving a shard for a cost that no longer exists.

Inspect the plan before pushing:

```bash
deno run --allow-read scripts/shard_test_files.ts --plan --total=8
```

### 📄 Docs-only PRs to Develop run all shards (Issue #4111)

This workflow accepts pull requests targeting Develop or `milestone/*`. Every
ready PR it accepts runs all 8 shards, including docs-only changes. These
rulesets require each named shard and `Test Results`, so docs-only PRs incur the
full coverage run to publish those checks. Draft PRs remain gated until they are
marked ready.

The `changes` job retains a `dorny/paths-filter` include list, but its result
does not gate coverage under the current triggers: the job's `code` output is
forced to `true` for both accepted targets. Unlisted paths also run coverage;
adding a code directory does not require updating this list to start the shards.
The merge job's no-code skip notice is likewise unreachable after successful
change detection with these triggers.

If the `changes` job fails, `merge` fails loudly. `Merge coverage & results` is
the aggregation job; neither the Develop nor the milestone ruleset requires it.
It publishes the separate required `Test Results` check when merged JUnit
exists. The partition-parity and lost-coverage gates therefore also run in each
shard (Issue #4125), so a failure there fails a required `Coverage shard <n>`
check, not only the merge job.

`quality.yml` is deliberately left unscoped: its repo-wide hygiene checks
(formatting, JSON validity, zero-length files, merge-conflict markers) apply to
any change, docs included.

```mermaid
flowchart LR
    PR["Ready PR to Develop or milestone/*"] --> CH["changes job<br/>code output forced true"]
    CH --> SH["8 coverage shards"]
    SH --> MG["merge job<br/>aggregate results"]
    CH -- "result != success" --> MG
    MG -- "shards ran" --> G["gate on shard statuses"]
    MG -- "changes failed" --> F["fail loudly"]
```

### 🔄 Refreshing `scripts/test-timings.json`

The committed map was generated from the merged JUnit of run
[`34684855745`](https://github.com/stSoftwareAU/NEAT-AI/actions/runs/34684855745)
— `generated` records when the document was written, not when the suite ran. One
entry has since been **removed** rather than re-measured:
[#4026](https://github.com/stSoftwareAU/NEAT-AI/issues/4026) made
`test/NEAT/Ratios.ts` ~15x cheaper, and no CI measurement of the new shape
existed yet, so the stale 317.8s was dropped and the file left unmeasured — the
planner's documented state for a file it has never seen. Deleting a superseded
entry is the right move in that position; inventing a replacement number is not.

The merge job republishes the map from the JUnit reports it already aggregates
and uploads it as the **`test-timings`** artifact (30-day retention). When the
suite's cost profile drifts — a heavy new suite lands, or a slow one is made
fast — refresh the committed copy:

```bash
gh run download <develop-run-id> -n test-timings -D /tmp/timings
cp /tmp/timings/test-timings.json scripts/test-timings.json
deno run --allow-read scripts/shard_test_files.ts --plan --total=8
```

A stale map is a slow build, never a broken one: unknown files still run exactly
once, and the parity gate below is unchanged.

```mermaid
flowchart LR
    subgraph coverage["coverage job (matrix, fail-fast: false)"]
        S0["shard 0<br/>slice → coverage-0 + junit-0.xml"]
        S1["shard 1<br/>slice → coverage-1 + junit-1.xml"]
        SN["shard N-1<br/>slice → coverage-N-1 + junit-N-1.xml"]
    end
    S0 --> M
    S1 --> M
    SN --> M
    subgraph merge["merge job (needs: changes + coverage, if: !cancelled)"]
        M["Re-verify parity → merge coverage-* (lcov)<br/>+ merge junit-*.xml → gate on shard statuses"]
    end
    M --> C["1 Codecov coverage report<br/>1 consolidated Test Results check"]
    M --> T["test-timings artifact<br/>per-file durations → scripts/test-timings.json"]
    T -. "committed, weights the next split" .-> coverage
```

**Per shard:** each matrix job sizes the V8 heap / parallelism to the runner,
runs its slice, and — if the runner OOM-kills the run — retries once while
**staying parallel**: it keeps `--parallel` but caps the worker pool via
`DENO_JOBS=2` and halves the V8 heap (Issue #3174). Each shard uploads its
partial `coverage-<shard>` dir, `junit-<shard>.xml`, and a
`shard-status-<shard>.txt` marker. Assertion failures (exit 1) leave the shard
job green so every shard can publish its results before the merge job fails the
build. A runner crash (any final exit other than 0 or 1, including a
signal-killed OOM that survives the retry) writes an `error:<code>` marker and
fails that required shard check. An exit 1 that still carries the fatal-OOM log
signature after the retry is a crash too (Issue #4124): it writes `error:oom`
and fails the shard check. The `always()` artifact step still uploads its
status, JUnit and coverage outputs for aggregation.

Two more failures also fail that required shard check (Issue #4125). A failed
partition verification (`shard_test_files.ts --verify`) writes `error:partition`
and stops the shard before any test runs. A run that recorded a status but left
no `coverage-<shard>/` dir writes `error:no-coverage`. Both fail the shard
rather than only the non-required merge job.

Both the initial plan and the scoped OOM recovery come from the unit-tested
[`scripts/coverage_run_plan.ts`](../../scripts/coverage_run_plan.ts)
(`planInitialRun` / `planOomRetry`), so the workflow has a single source of
truth for heap size, worker cap, and the `--parallel` flag.

Resource allocation on the first attempt:

- 8+ cores and 8+ GB RAM: 70% memory, parallel enabled
- 4+ cores and 4+ GB RAM: 60% memory, parallel enabled
- Under 4 cores or 4 GB: 50% memory, no parallelism

### 🧠 Why the OOM recovery stays parallel (Issue #3174)

> [!IMPORTANT]
> A coverage-shard OOM is **concurrency-driven, not a single leaky file**. Do
> **not** re-propose a single-threaded / serial re-run as the fix — it was tried
> and deliberately abandoned. See below.

An earlier design reacted to a shard OOM by re-running the **whole slice
single-threaded** — it dropped `--parallel` entirely and only halved the heap.
On a memory-heavy shard that serial re-run blew the 60-minute job timeout,
defeating the point of the parallel suite, so #3174 **reverted** it.

The root cause is that no single test file is a runaway leak — each of the
heaviest peaks in the ~120–210 MB range (measured with
`/usr/bin/time -l deno test -A --v8-flags=--expose-gc <file>`). Under
`--parallel`, `DENO_JOBS` (≈ CPU count) workers each hold a slice of that heap
at once, so peak concurrent memory is roughly `workers × per-file heap` plus the
shared WASM activation/compilation caches. On the 4-core CI runner the default 4
workers multiply the per-file footprint enough to trip the OOM killer on the
heaviest shards.

That is why the correct lever is the **worker count**, not a hunt for one leaky
file:

- Halving the heap alone (the original behaviour) leaves the same number of
  workers competing for less memory — it does not cut peak concurrent heap.
- Dropping to serial fixes memory but destroys throughput and blows the job
  timeout — the abandoned approach.
- Capping `DENO_JOBS=2` on the recovery lowers peak concurrent heap **and**
  keeps the run parallel, so the safety net stays fast.

A run that was already serial (a genuinely tiny runner, < 4 cores / < 4 GB)
stays serial on the retry with the reduced heap.

```mermaid
flowchart TD
    A[Shard slice] --> B["Initial run<br/>--parallel, DENO_JOBS=auto, full heap"]
    B --> C{Exit code}
    C -->|"0 / 1, not OOM"| E["Record pass/fail status"]
    C -->|"OOM exit or fatal-OOM log"| D["Scoped retry<br/>--parallel, DENO_JOBS=2, half heap"]
    D --> R{Final exit code}
    R -->|"0, or 1 without fatal-OOM log"| E
    R -->|"other, or 1 with fatal-OOM log"| X["Record error status<br/>fail shard step"]
    C -->|"other"| X
    X -->|"if: always()"| U["Upload shard artifact"]
    E --> U
    U --> M["Merge job<br/>merge coverage + JUnit, gate on shard statuses"]
```

**Merge job:** re-verifies partition parity, checks the
[coverage merge gate](#-coverage-must-never-go-missing-silently-issue-3550),
merges the partial coverage dirs into one `.coverage.lcov` via `deno coverage`,
merges the per-shard JUnit reports into a single `junit.xml` via
[`scripts/merge_junit.ts`](../../scripts/merge_junit.ts), publishes one
consolidated Test Results check + Codecov upload, then fails the build if any
shard reported test failures (`failed`) or a runner crash (`error`/missing
status).

**Initial OOM retry triggers:** exit 133/134/137/143 or a fatal-OOM log
signature triggers one retry, still parallel, with `DENO_JOBS=2` and half the
heap. The retry's result is final; an OOM on that attempt does not retry again.

**Final per-shard exit code meanings (after any OOM retry):**

| Final exit code   | Meaning            | Shard Action                                                          |
| ----------------- | ------------------ | --------------------------------------------------------------------- |
| 0                 | All tests passed   | Marker `passed`                                                       |
| 1                 | Test failures      | Marker `failed`; merge job fails build                                |
| 1 + fatal-OOM log | OOM survived retry | Marker `error:oom`; shard job fails after artifact data is written    |
| 133/134/137/143   | OOM / signal       | Marker `error:<code>`; shard job fails after artifact data is written |
| Other             | Unexpected error   | Marker `error:<code>`; shard job fails after artifact data is written |

**Tuning shard count:** set the workflow-level `SHARD_TOTAL` env **and** the
`coverage` job's `strategy.matrix.shard` list to the same value —
`test/ci/CoverageShardMatrix.ts` fails CI if they diverge.

### 🚨 Coverage must never go missing silently (Issue #3550)

> [!IMPORTANT]
> Shard coverage directories are **non-hidden** (`coverage-<shard>/`, never
> `.coverage-<shard>/`). `actions/upload-artifact` defaults to
> `include-hidden-files: false`, so a dot-prefixed directory is dropped from the
> artifact without failing anything.

That footgun cost real coverage: shards wrote `.coverage-<shard>/`, the artifact
carried only `junit-<shard>.xml` + `shard-status-<shard>.txt`, the merge job's
glob came back empty, and the step printed "skipping coverage report" and exited
0 — a lost input reported as a clean run.

Two guards now make the failure loud:

1. [`scripts/coverage_merge_gate.ts`](../../scripts/coverage_merge_gate.ts) — if
   any shard uploaded a status marker it ran tests, so at least one
   `coverage-<shard>/` dir must exist. An empty glob then exits **1**. Only when
   nothing at all was uploaded does it exit **2** (skip), because the
   shard-status gate already reports that crash.
2. The merge step asserts `.coverage.lcov` is non-empty, so a merge that
   produced no report fails instead of silently skipping the Codecov upload.

```mermaid
flowchart TD
    G["Merge job: coverage_merge_gate.ts"] --> D{"coverage-*/ dirs?"}
    D -->|"yes"| M["deno coverage → .coverage.lcov"]
    D -->|"no, but shard-status-*.txt present"| F["❌ exit 1 — coverage lost"]
    D -->|"no artifacts at all"| S["exit 2 — skip; shard-status gate fails build"]
    M --> L{".coverage.lcov non-empty?"}
    L -->|"yes"| U["Upload to Codecov"]
    L -->|"no"| F2["❌ exit 1 — empty report"]
```

The gate's decision logic is unit-tested in
[`test/ci/CoverageMergeGate.ts`](../../test/ci/CoverageMergeGate.ts), and
`test/ci/CoverageShardArtifactPaths.ts` fails CI if a hidden path is ever
re-introduced into the shard artifact.

## 🧱 Native engine caches (Issue #4407)

The commit-pinned Rust engines the native tests load are restored from the
Actions cache, or built on a miss, by the local composite action
`.github/actions/native-engine`. It covers the NEW and LEGACY
`libneat_ai_backpropagation.so` libraries. The workflows `coverage.yaml` and
`native-backprop.yml` call it. NEAT-AI-Discovery is not one of them: it is part
of `libneat_ai`, which `coverage.yaml` builds once and hands to every shard.

- **Key.**
  `native-<engine>-<rev>-<runner OS>-<ImageOS>-<arch>-<rustc version>-<RUSTFLAGS>-<script hash>`.
  Any change to the pin, the runner image, the compiler, the flags or the build
  script misses the cache.
- **Pins.** The two commits and the portable `RUSTFLAGS` live in the `prepare`
  step of `.github/actions/native-engine/action.yml`. The build commands live in
  `scripts/native_engine.sh`. The workflows hold no pin of their own.
- **Who writes.** Only a push to Develop saves. On each Develop push the
  `seed-native-engines.yml` workflow builds and saves either engine whose key is
  not cached yet. A pull request restores the Develop cache and never writes
  one.
- **Moving a pin.** The pull request that moves a pin misses the cache and
  builds from source. Its build is not saved, so later runs on that branch build
  again. The seed run after the pin merges to Develop saves the new engine.

```mermaid
flowchart TD
    A["Workflow calls the native-engine action"] --> B{"Cache key hit?"}
    B -- "yes" --> C["Use the cached engine; skip the build"]
    B -- "no" --> D["Build from the pinned commit"]
    D --> E{"Push to Develop?"}
    E -- "yes" --> F["Save to the Actions cache"]
    E -- "no (pull request)" --> G["Use the build; do not save"]
```

## 🔧 quality.sh failures

The `quality.sh` script runs these steps in order:

1. `deno outdated --update --latest` — Update dependencies
2. `deno fmt` — Format code
3. `deno lint --fix` — Lint with auto-fix
4. Bash syntax check — Validates `.sh` files
5. `deno check` — Type-check
6. `./build.sh --verify-only` — Sync `wasm_activation/pkg` from the pinned
   NEAT-AI-core (verify-only; CI never auto-advances `neatCore.rev`)
7. NEAT-AI's own Rust library — Checks and builds `libneat_ai`
8. `deno test` — Run all tests with leak detection

### 🦀 `ScorerStrictError` during `deno test` (Issue #3815)

A `rust_scorer` exec or parse failure throws instead of logging a warning and
falling back to WASM scoring. The failure text carries the scorer's stderr
verbatim under a `--- rust_scorer stderr ---` heading — read that first: it is
the real fault, and a fallback would otherwise have reconciled an entirely dead
native scoring path to a green run (Issue #3810).

**There is no longer an opt-out** (Issue #3871). Issue #3815 made the throw
opt-in, Issue #3864 made it the default, and Issue #3871 deleted the degrading
path it selected. `NEAT_AI_RUST_SCORER_STRICT=0` is now **refused** with a
`ConfigurationError` at config resolution rather than quietly ignored, because
an operator who asked for a degraded run instead of a failed one has to be told
the choice no longer exists. `=1` is still accepted, as a no-op.

A missing or too-old binary is still a graceful skip for the **library** — the
request never reached the native engine, so the TypeScript/WASM engine serves
it. `quality.sh` is stricter: `rust_scorer` is a hard requirement of the test
run and the gate fails loud when it cannot be resolved from `PATH`,
`--rust-scorer-bin=`, or a sibling `../NEAT-AI-scorer` checkout. The
`--wasm-scorer` and `--test-both-scorers` comparison lanes were removed with the
fallback; passing either now names the removal and exits 1.

**A corrupt dataset is not a `ScorerStrictError`** (Issue #3831). `evaluateDir`
checks each `.bin` file's length against the record size before the native
scorer runs, so a truncated corpus fails as a `DatasetError` with
`reason === "CORRUPT_DATA"` naming the file, the trailing byte count and the
record size — identically on the native and WASM paths. If a scorer failure
still slips past that pre-flight, `isCorruptDatasetFailure` classifies its
stderr and raises the same `DatasetError` before the scorer failure can escalate
it. Seeing `ScorerStrictError` therefore means a genuine backend fault, not bad
data.

### 🎮 GPU is not exercised by default — `--gpu-scorer` (Issue #3869)

> [!IMPORTANT]
> `./quality.sh` forces `NEAT_SCORER_GPU=off` on every lane, so **the GPU
> scoring path never runs in CI**. That is deliberate, not an oversight:
> `rust_scorer` defaults to `--gpu auto`, directory/batch scoring then builds a
> Metal/wgpu context per process, and four parallel evolve tests each holding
> one OOM the host (jetsam SIGKILL / exit 137).

`./quality.sh --gpu-scorer` adds an **opt-in** smoke lane that does exercise it.
It is added _alongside_ the existing lanes — the default lane still runs, still
with `NEAT_SCORER_GPU=off` — so a plain `./quality.sh` is unchanged.

Two levers keep the lane inside the memory budget rather than reproducing the
OOM:

| Lever             | Choice        | Why it fits                                                                                                                    |
| ----------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **Subset**        | `test/score/` | The jetsam signature is _evolve_ tests, which sit near the ~4060 MB / 4192 MB heap ceiling. The scorer subset contains none.   |
| **Serialisation** | `DENO_JOBS=1` | The OOM is four parallel contexts. One worker holds at most one, so the multiplier is removed rather than merely made smaller. |

The lane's GPU mode is set explicitly to `auto` — which _is_ the `rust_scorer`
default — so a leftover `export NEAT_SCORER_GPU=off` in the operator's shell
cannot quietly turn it back into a second CPU lane.

#### The pre-flight is the point

The regression this lane must not have is a run that _looks_ like GPU coverage
and is not: `auto` finds no adapter, the scorer silently scores on CPU, and the
lane reports green. So the verdict is taken from the **scorer's own reported
backend** (the `gpuBackend` field of its directory-mode JSON), never from the
environment variable it was handed.
[`scripts/check_gpu_scorer.ts`](../../scripts/check_gpu_scorer.ts) scores a tiny
two-creature fixture twice and
[`scripts/lib/gpuScorerProbe.ts`](../../scripts/lib/gpuScorerProbe.ts)
classifies the pair:

```mermaid
flowchart TD
    A["--gpu off control run"] --> B{"exit 0 and every<br/>gpuBackend = cpu-fallback?"}
    B -->|"no"| F["❌ exit 1 — the probe itself is broken<br/>(not a missing GPU)"]
    B -->|"yes"| C["--gpu on run"]
    C --> D{"exit 0?"}
    D -->|"no"| S["⏭️ exit 2 — no usable GPU on this host<br/>quality.sh skips the lane, exit 0"]
    D -->|"yes"| E{"gpuBackend"}
    E -->|"metal / vulkan / dx12 / gl"| G["✅ exit 0 — run test/score/ with GPU"]
    E -->|"cpu-fallback"| F2["❌ exit 1 — a GPU was demanded<br/>and the CPU ran anyway"]
```

The control run matters: without it a broken binary or fixture would be
indistinguishable from a host with no GPU, and a real fault would be reconciled
to a clean skip.

**Contributors without a GPU get the skip**, printed with the scorer's own
reason, and `quality.sh` still exits 0. A failing pre-flight is never downgraded
to a skip.

If the lane returns instead with exit 137 / a jetsam SIGKILL, the parallel OOM
has come back — check that the subset and `DENO_JOBS=1` above are still in
force, and do **not** promote the lane onto the default path.

> [!NOTE]
> A GPU/CPU **numeric** divergence surfaced by this lane is a scorer-side
> finding, not a `quality.sh` one — it belongs with
> [stSoftwareAU/NEAT-AI-scorer#579](https://github.com/stSoftwareAU/NEAT-AI-scorer/issues/579).

If discovery checks fail with exit codes 137 or 9 (segfault), the script
provides diagnostic guidance. See
[Discovery troubleshooting → Architecture mismatch](DISCOVERY.md#-architecture-mismatch-errors-arm64-vs-x86).

## See also

- [Memory troubleshooting](MEMORY.md) — for the OOM retry logic referenced
  above.
- [Discovery troubleshooting](DISCOVERY.md) — segfault / exit-code-137 diagnosis
  when the discovery library is broken.
- [`../../CONTRIBUTING.md`](../../CONTRIBUTING.md) — full quality-gate workflow
  for contributors.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
