## Summary

Added `TrainOptions.trainer: "ordinary"`, negotiated through variational v1
before training. Unset options still omit the wire field. Updated the native
regressions, capability capture, documentation and CI engine pin.

Added a test that importing the crossover corpus recorder writes nothing. The
guard that makes it pass is now on Develop as well
([#4493](https://github.com/stSoftwareAU/NEAT-AI/issues/4493)), so this PR no
longer changes the recorder
([#4532](https://github.com/stSoftwareAU/NEAT-AI/issues/4532)).

Closes #4519.

## Spec

### Intent and Rationale

- Bias and ordinary-gradient tests need a controlled trainer; ordinary runs
  outside those explicit requests retain native mode selection.
- Both synchronous and asynchronous training share the bridge and native request
  validation. Unsupported explicit selection fails before training.

### Essential Design Decisions

- The setting accepts only `ordinary`; other variational experiments remain
  outside this change. Support requires variational v1 listing `ordinary`.
- The scheduler still omits mode selection. Its deadline probe fixes the child
  process seed to 3, observed to draw ordinary in the tested engine, rather than
  adding an evolution option.
- Tests select `ordinary` when they check that a bias trains, or when they send
  the fixed seed 1 to real training to check ordinary-gradient or
  synthetic-synapse behaviour. Seed 1 draws the variational trainer. Contract
  tests of the bridge and other random-seed tests keep native mode selection.
- Existing assertions are retained. Only trainer inputs change.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@46db04418fd5 — since
  2026-12-28T15:20:57Z (issue opened) — NOT verified: `RustTrainDirBridge.ts` is
  named without a directory and is not a file at the root of Develop, so it was
  not checked
- Classification: **actionable**. Independently queried GitHub commit history
  since issue creation for the full bridge path, all three named test files, the
  native-engine action and `INTENT.md`: all returned no commits. No `INTENT.md`
  is tracked in this checkout.
- Built Backpropagation Develop `038b3a25625dfc0ef08e449fd8978603469f6820`
  (0.1.74) and legacy `f444bc4c1d73c088e8ec1188252df6da4501efca` (0.1.49), using
  host defaults on ARM Linux. CI retains its portable x86 CPU flags.
- `test/fixtures/breed/crossover/record.ts` recorded at module scope, and test
  discovery imports every `test/**/*.ts` file
  ([#4532](https://github.com/stSoftwareAU/NEAT-AI/issues/4532)). Adding
  `RustTrainDirOrdinary.ts` moved the recorder from coverage shard 5 to shard 6,
  alongside `test/scripts/FormatConsistency.ts`, which then failed in CI. It now
  uses the `import.meta.main` guard its sibling recorders already use, which
  Develop added too.

## Evidence

Backend-only change; no visual surface changed.

The request and capability contract was checked against the tested engine's
[`ffi.rs`](https://github.com/stSoftwareAU/NEAT-AI-Backpropagation/blob/038b3a25625dfc0ef08e449fd8978603469f6820/backpropagation/src/ffi.rs).
`test/fixtures/native-backprop/capabilities-variational.json` was captured from
that build's CLI; earlier captures and legacy coverage remain.

A direct native comparison using seed 1 confirmed that the variational draw
holds biases and trains a subset of weights. On the productive deadline fixture,
it reached error 0.00021436390426334828 after one epoch, below the 0.05 target,
and returned before the deadline. Explicit ordinary mode reached the deadline
instead. The normalisation test now compares the ordinary accumulation algorithm
rather than a drawn experiment.

To find tests that depend on the draw, the pinned engine was rebuilt locally
with every entry of `MODE_GRID` set to variational. Before the test changes,
`test/propagate` and `test/optimization` reported **474 passed, 2 failed**: the
`IF` bias-recovery test and `traceNode`. Other affected tests passed while no
longer exercising the ordinary trainer, so they were identified by reading their
seeds and assertions. After the changes, the same files plus
`test/transfer/Checkpoint.ts` reported **501 passed, 1 failed** on that rebuilt
engine. The failure is `traceNode`, which trains through `evolveDataSet` and so
has no trainer option. One run of it made 88 native training calls; with the
unmodified engine it fails only if none of them that records a bias draws
ordinary, so it is unchanged.

```mermaid
flowchart LR
    O[TrainOptions] --> B[Shared training bridge]
    B --> C{Explicit ordinary?}
    C -->|yes| V[Require variational v1 and ordinary mode]
    V --> W[Send variational mode ordinary]
    C -->|no| U[Omit variational field]
    W --> N[Native trainer]
    U --> N
```

## Reproduction

- **symptom** — h2's bias remained 0.1 although the frozen parts stayed intact.
- **status** — `verified` — observed the original frozen-training test fail
  against unchanged base code with the Develop build, then pass with explicit
  ordinary selection. Both reported deadline failures and the normalisation
  failure also reproduced before their fixture changes.
- **regression test** —
  `test/architecture/training/RustTrainDirFrozen.ts::Issue #4240: trainDir trains a creature with frozen parts and leaves them bit-identical`

## Test Plan

The counts in this section were measured while the change was built, before the
latest Develop merge. Current results are under Merge verification.

- `test/architecture/training/RustTrainDirOrdinary.ts`: sync/async forwarding,
  omission for current and older libraries, unsupported versions/modes, absent
  capability symbols, malformed capability fields and direct request rejection.
  Initial pre-implementation run: 2 passed, 5 failed. Final tests pass using a
  real producer capability capture and the existing ABI double.
- `test/architecture/training/RustTrainDirFrozen.ts` and
  `test/propagate/NormaliseGradients.ts`: explicit ordinary selection; no
  assertions removed or weakened.
- `test/architecture/training/NativeDeadlineIntegration.ts`: productive direct
  and worker probes request ordinary; scheduler probe seeds its child process.
  Expired and legacy scenarios retain their previous mode inputs. All existing
  assertions remain.
- Explicit ordinary selection, with assertions unchanged, in
  `test/transfer/Checkpoint.ts` and these files under `test/propagate/`: `IF.ts`
  (bias recovery), `Identity.ts`, `bias/Simple.ts`, `biasIdentity/Simple.ts`,
  `simple/Simple.ts`, `Minimum.ts`, `MinimumGradientFlow.ts`,
  `MaximumGradientFlow.ts`, `IFWeightedDistribution.ts`, `large/Train.ts`,
  `large/ProductionScale.ts` and the
  `SyntheticSynapses{AggregateNeurons,Integration,ProductionScale,Validation}.ts`
  files.
- `test/propagate`, `test/optimization` and `test/transfer/Checkpoint.ts` with
  the unmodified pinned NEW engine: **502 passed, 0 failed**.
- `test/ci/NativeBackpropWorkflow.ts`: executes the native CI shell command
  through controlled external `timeout` and `deno` boundaries and verifies both
  regression files reach a `deno test` invocation. Negative cases reject an
  echo-only command and either omitted regression. Existing checks remain; the
  real CI lane still builds both NEW and LEGACY engines and runs the tests.
- Pre-PR verifier item 1: reproduced the filename helper's false positive with
  an echo-only command (**0 passed, 1 failed**), then replaced the source
  substring checks with the execution checks above.
  `deno test -A test/ci/NativeBackpropWorkflow.ts < /dev/null`: **15 passed, 0
  failed**. Targeted lint, type checking and formatting also pass.
- `test/breed/RustCrossoverParity.ts`: new case imports the recorder with write
  permission denied. It failed with `NotCapable` before the guard and passes
  with it. The existing corpus assertions are unchanged; the file reports **92
  passed, 0 failed**.
- Targeted run: **141 passed, 0 failed**, covering the native-training files
  above plus `test/architecture/training/NativeBackpropCapabilities.ts`,
  `test/architecture/training/RustTrainDirDeadline.ts`,
  `test/architecture/training/RustTrainDirOutputWeights.ts`,
  `test/architecture/training/NativeBackpropTrainNonBlocking.ts`,
  `test/config/TrainOptions.ts`, `test/ci/NativeEngineCache.ts` and
  `test/scripts/FormatConsistency.ts`, with both real native builds configured.
- The native CI lane's `deno test` command: **85 passed, 0 failed**.
- Repository-wide `deno fmt --check` passes, as do lint and type checks on the
  test files changed for explicit selection. The recorder fix needed no
  dependency manifest or lockfile change.

## Merge verification

The branch now includes Develop up to `5b1f16b9`: the repeatable breeding test
([#4539](https://github.com/stSoftwareAU/NEAT-AI/issues/4539)) and the removal
of helpers only the TypeScript operators used
([#4453](https://github.com/stSoftwareAU/NEAT-AI/issues/4453)). The only
conflicts were the package version in `deno.json`, `neat-ai/Cargo.toml` and
`Cargo.lock`; all three take Develop's 9.1.133. The merged tree type-checks with
the helpers removed.

Run on the merged tree:

- `deno fmt --check`, `deno lint src test bench mod.ts`, `deno check`,
  `cargo fmt --check` and `cargo clippy` with warnings denied pass.
- `test/wasm/WasmEvolveDirCoverage.ts`,
  `test/NEAT/SquashEffectivenessTracker.ts`,
  `test/architecture/NewbornGrace.ts`,
  `test/architecture/training/FinalisationWindow.ts`,
  `test/mutate/AddNeuronSynapseOrder.ts`, `test/ci/NativeBackpropWorkflow.ts`,
  `test/breed/RustCrossoverParity.ts`,
  `test/scripts/RecordersOnlyRecordWhenRun.ts`,
  `test/scripts/RustCrateVersion.ts`, `test/scripts/FormatConsistency.ts`,
  `test/architecture/training/RustTrainDirOrdinary.ts` and
  `test/ci/NativeEngineCache.ts`: **173 passed, 0 failed**.
- `test/architecture/training/RustTrainDirFrozen.ts`,
  `test/architecture/training/NativeBackpropCapabilities.ts`,
  `test/config/TrainOptions.ts` and `test/transfer/Checkpoint.ts`: **55 passed,
  8 failed**. All eight failures are tests that need
  `libneat_ai_backpropagation`, which is not available in this container. CI
  runs them on the pushed head.

The full `./quality.sh` gate was not run; CI runs the full suite on the pushed
head.

Skipped or unverified: GPU smoke testing and native Discovery availability.
