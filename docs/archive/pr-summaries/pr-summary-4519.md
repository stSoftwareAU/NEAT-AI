## Summary

Added `TrainOptions.trainer: "ordinary"`, negotiated through variational v1
before training. Unset options still omit the wire field. Updated the native
regressions, capability capture, documentation and CI engine pin.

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
- Existing frozen-value, frozen-mark, training, normalisation and deadline
  assertions are retained. Only their trainer inputs change.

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
- The full gate's sole failure is the existing corpus-recorder formatting fault
  tracked by [#4532](https://github.com/stSoftwareAU/NEAT-AI/issues/4532). The
  recorder changed formatting only; its generated change was restored and is
  absent from the final diff.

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
- `test/ci/NativeBackpropWorkflow.ts`: executes the native CI shell command
  through controlled external `timeout` and `deno` boundaries and verifies both
  regression files reach a `deno test` invocation. Negative cases reject an
  echo-only command and either omitted regression. Existing checks remain; the
  real CI lane still builds both NEW and LEGACY engines and runs the tests.
- Pre-PR verifier item 1: reproduced the filename helper's false positive with
  an echo-only command (**0 passed, 1 failed**), then replaced the source
  substring checks with the execution checks above.
  `deno test -A test/ci/NativeBackpropWorkflow.ts < /dev/null`: **15 passed, 0
  failed**. Targeted lint, type checking and formatting also pass. The worker
  will re-run the full quality gate and pre-PR verifier.
- Earlier targeted run: **138 passed, 0 failed**, covering the files above plus
  `test/architecture/training/NativeBackpropCapabilities.ts`,
  `test/architecture/training/RustTrainDirDeadline.ts`,
  `test/architecture/training/RustTrainDirOutputWeights.ts`,
  `test/architecture/training/NativeBackpropTrainNonBlocking.ts`,
  `test/config/TrainOptions.ts`, `test/ci/NativeEngineCache.ts` and
  `test/scripts/FormatConsistency.ts`, with both real native builds configured.
- Targeted formatting, lint and type checks passed; the full gate also passed
  repository-wide lint, shell syntax and type checking. No dependency manifest
  or lockfile change was needed for this implementation.
- `./quality.sh < /dev/null`: **10,077 passed, 1 failed, 44 ignored**. Failure:
  `test/scripts/FormatConsistency.ts`, `Found 1 not formatted file`, naming
  `test/fixtures/breed/crossover/cases.json` after recorder discovery. The first
  gate attempt stopped at a missing scorer; a temporary scorer build supplied
  that prerequisite for the completed run. No further full-suite retry was made
  for the independently tracked recorder fault.

## Merge verification

CI has not been run on this branch. The full gate remains red on the existing
#4532 fault; no PR was created or branch pushed in this pass.

Skipped or unverified: GPU smoke testing and native Discovery availability; the
gate reported 44 ignored tests. Remaining limitation: #4532 prevents a green
full gate. No known native-training failures remain in the exercised tests.
