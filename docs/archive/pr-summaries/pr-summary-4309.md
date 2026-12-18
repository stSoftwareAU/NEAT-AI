## Summary

`evolveDir` now refuses, before the first generation, a run that would train
(`trainPerGen > 0`) with a cost the Rust trainer does not take. It throws
`RustTrainDirError` with reason `COST`; the message names the cost, lists
`MSE, MAE, RMSE`, and says to use one of them or set `trainPerGen: 0`. Before,
such a run (for example `CROSS_ENTROPY`) evolved to the end while every training
task failed with `COST` and was only logged. Closes #4309.

## Spec

### Intent and Rationale

- The start-up check #4262 added (`BackpropPreflight.ts`) already runs before
  workers start for exactly this kind of quiet failure; the cost check joins it
  there instead of adding a second preflight.
- The cost is checked before the library, so the refusal needs no library and
  names the thing the caller must change.

### Essential Design Decisions

- One owner for the rule: `isNativeTrainCost` / `NATIVE_TRAIN_COSTS` in
  `src/architecture/training/NativeBackpropLibrary.ts`. The refusal wording is
  now `unsupportedTrainCostMessage` there, called by both the per-task check
  (`rustTrainDirUnsupportedReason` in `RustTrainDirBridge.ts`) and the start-up
  check, so the two cannot disagree. The per-task message text is unchanged.
- `assertBackpropLibraryForRun` is renamed `assertBackpropReadyForRun` and takes
  the cost name as a required parameter, since it now checks more than the
  library. Its only callers are `evolveDir` and its own tests.
- `evolveRL` is unchanged: it builds `Neat` with an empty worker pool, so it
  never dispatches training (comment at `src/creature/CreatureTraining.ts` near
  the `new Neat(` call in `evolveRL`). `evolveDataSet` goes through `evolveDir`
  and gets the check.
- The default `trainPerGen` is above 0 for every cost (population-scaled for
  `CROSS_ENTROPY`, `MAPE`, `MSLE`, `HINGE`; `1` for custom costs), so those runs
  must now set `trainPerGen: 0` explicitly. This follows the issue's "Expected"
  section; the docs and CHANGELOG say so.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@29b8fa39812e — since
  2026-12-17T04:45:20Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**.
- The issue lists `CostFX` among `NATIVE_TRAIN_COSTS`; at the head the list is
  `MSE`, `MAE`, `RMSE` only, and the check follows the code.
- Not checked (as the issue noted): whether any caller, such as GRQ with a
  custom cost and the default `trainPerGen`, relied on a run carrying on without
  training. Such a run is now refused at start.

## Evidence

Backend-only change. The new evolveDir test was run against the base-branch
production files (restored with `git checkout origin/Develop -- <src files>`)
with the native library present, and failed exactly as the issue describes:

```text
Worker processing error: RustTrainDirError: trainDir runs only on the Rust trainer (libneat_ai_backpropagation), which cannot take this request: cost CROSS_ENTROPY is not supported (the Rust trainer takes MSE, MAE, RMSE).
evolveDir: trainPerGen > 0 with a cost the Rust trainer does not take stops before the first generation (Issue #4309) ... FAILED (185ms)
error: AssertionError: Expected function to reject.
```

At the head it passes. Issue numbers added as provenance: #4262: evolveDir keeps
evolving without backprop when the training library is missing; #4309: this
issue.

```mermaid
flowchart LR
    A[evolveDir] --> B{trainPerGen > 0?}
    B -- no --> E[evolve]
    B -- yes --> C{cost in MSE/MAE/RMSE?}
    C -- no --> X[RustTrainDirError COST]
    C -- yes --> D{library loads?}
    D -- no --> Y[RustTrainDirError LIBRARY_MISSING]
    D -- yes --> E
```

## Test Plan

- `test/architecture/training/NativeBackpropPreflight.ts`:
  - Edited: the three #4262 tests now call `assertBackpropReadyForRun` with
    `"MSE"`; every assertion is unchanged and they still reach the library
    check.
  - Added: `CROSS_ENTROPY`, `MAPE`, `MSLE`, `HINGE` are refused with `COST`, and
    the message names the cost, `MSE, MAE, RMSE` and `trainPerGen: 0`. `MSE`,
    `MAE`, `RMSE` with a missing library pass the cost check and reach
    `LIBRARY_MISSING` (the allowed control). `CROSS_ENTROPY` with a missing
    library is refused for `COST` (the cost is checked first). `trainPerGen: 0`
    with `CROSS_ENTROPY` and no library returns.
- `test/creature/EvolveDirBackpropPreflight.ts`, added:
  - The `CROSS_ENTROPY` + `trainPerGen: 2` run rejects with `COST`, leaves the
    creature unchanged and writes nothing to the store.
  - Control: `CROSS_ENTROPY` + `trainPerGen: 0` evolves at least one generation.
    The existing #4262 MSE test is the training control.
- `test/architecture/training/RustTrainDirBridge.ts`, unchanged: its `COST` case
  still passes with the per-task wording.
- Targeted run on the head, with `libneat_ai_backpropagation` and `rust_scorer`
  built from NEAT-AI-Backpropagation and NEAT-AI-scorer: those three files, 37
  passed, 0 failed.
- `./quality.sh --rust-scorer-bin=<built rust_scorer>` with
  `NEAT_AI_BACKPROP_LIB_PATH` set: passed, 9850 passed, 0 failed, 45 ignored.
  This host has neither native dependency, so a plain `./quality.sh` refuses at
  the scorer check before any step. Both were built in `/tmp` for this run.
- Independent Spec and Standards reviewers each read the diff: Spec found every
  requirement in "Expected" met. Standards found no violation. Its one
  `optional` note, about `BINARY_CROSS_ENTROPY`, does not apply: that name is
  not a `costName` (`BUILT_IN_COST_NAMES` in `src/Costs.ts`).
