## Summary

Display signed milliseconds in the training epoch's small-budget warning so zero
and expired budgets remain visible. Added deterministic regression coverage and
documented the diagnostic. Closes #4218.

## Spec

### Intent and Rationale

- Duration formatting with `ignoreZero: true` erased zero budgets; clamping also
  erased the amount by which a deadline had expired. Interpolate `budgetMs`
  directly in `runSingleEpoch`.

### Essential Design Decisions

- Preserve deadline decisions, warning wording, colour and ordinary elapsed-time
  formatting. The scheduler's separate negative-budget clamp remains unchanged,
  as required by the executor plan; the issue's claim that it already preserves
  negative budgets does not match `src/NEAT/NeatScheduling.ts`.
- Executor instructions prohibit delegation. No independent reviewer agents were
  dispatched; the acceptance and standards assessments below are self-review,
  with no independent-review provenance claimed.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@188f03abe1c5 — since
  2026-12-06T03:03:27Z (issue opened) — NOT verified: `GRQ-11-nigel.log` is
  named without a directory and is not a file at the root of Develop, so it was
  not checked; `Math.max` is named without a directory and is not a file at the
  root of Develop, so it was not checked; `Math.round` is named without a
  directory and is not a file at the root of Develop, so it was not checked;
  `NeatScheduling.ts` is named without a directory and is not a file at the root
  of Develop, so it was not checked; `setup.ID` is named without a directory and
  is not a file at the root of Develop, so it was not checked
- Classification: **actionable**. Independently queried GitHub's commits API for
  `src/architecture/training/TrainingEpoch.ts`, `src/NEAT/NeatScheduling.ts` and
  `INTENT.md` on Develop since the issue opened: each returned an empty list.
  Develop remained at `188f03abe1c59ba4f284da24153a2e4641e09784`. `INTENT.md` is
  absent locally and its GitHub contents request returned 404. No acceptance
  requirement had already landed.

## Evidence

- #4218: 'implausibly small budget of (< 1000ms)': the budget renders blank
  because format(0, {ignoreZero:true}) returns an empty string.
- Backend logging change; no visual surface changed. The regression calls the
  real `runSingleEpoch`, training setup, MSE cost, activation and propagation
  with a one-record binary dataset, a fixed clock and captured logger output.
- `test/architecture/training/TrainingEpoch.ts` checks the complete warning
  after stripping ANSI codes for 0, -500 and 999ms, and the ordinary `2s`
  elapsed-time message at the 1000ms boundary. Each case confirms training
  stopped and marked the timeout after processing one record.

## Reproduction

- **symptom** —
  `Training 4b3d25ee had an implausibly small budget of  (< 1000ms) — likely a queue delay or misconfiguration; no useful training performed.`
- **status** — `verified` — observed both zero and -500ms cases fail against the
  unchanged base production code with the exact blank-budget warning above, then
  pass after the fix. The 999ms and 1000ms controls passed before and after.
- **regression test** —
  `test/architecture/training/TrainingEpoch.ts::TrainingEpoch - timeout reports a budget of 0ms`
  and `TrainingEpoch - timeout reports a budget of -500ms`.

## Acceptance Criteria

- **met** — Print the raw signed budget in ms (e.g. `budget=-8420ms`), matching
  `NeatScheduling.ts`. — evidence:
  `src/architecture/training/TrainingEpoch.ts::runSingleEpoch` and
  `test/architecture/training/TrainingEpoch.ts`. The diagnostic uses numeric
  milliseconds; the scheduler's existing clamp is outside this fix's scope.
- **met** — **Regression test:** a unit test that the warning text for
  `budgetMs = 0` and `budgetMs = -500` contains a number
  (`/budget of -?\d+ms/`). — evidence:
  `test/architecture/training/TrainingEpoch.ts` asserts the complete messages
  containing `budget of 0ms` and `budget of -500ms`.

## Standards Review

- Self-review found the diff scoped to the warning, its behavioural regression
  and documentation. No existing test assertions were changed or removed.
  Checked Australian English, existing logging and mocking APIs, restoration of
  clock/logger state, temporary-file cleanup, insertion context and unchanged
  timeout decisions. No new dependency, public API or persisted-data shape was
  introduced by this implementation.

## Test Plan

- Added `test/architecture/training/TrainingEpoch.ts`: initial run had two
  expected failures (0 and -500ms) and two passing controls; final run passed
  all four cases.
- Relevant training regression run passed **39 tests** across that new file,
  `test/architecture/training/TrainingTaskWatchdog.ts`,
  `test/architecture/training/TrainingLoop.ts`,
  `test/architecture/training/TrainingOutcome.ts`,
  `test/NEAT/PerTaskTrainingTimeout.ts` and
  `test/NEAT/TrainingTaskDeadlineImmutable.ts`. Used
  `NEAT_AI_BACKPROP_ENABLED=0`, the documented WASM mode: the initial invocation
  failed one existing training-loop test because the native trainer was absent.
- Targeted `deno fmt`, `deno lint` and `deno check` passed.
- Full `./quality.sh` passed with `--rust-scorer-bin` pointing to a temporary
  release build: **10,788 passed (5 steps), 0 failed, 55 ignored**. The initial
  startup attempt failed because `rust_scorer` was missing; built it outside the
  repository and reran successfully. The gate included both UUID and semantic
  version stability tests.
- Searched the training manual, timeout guide, source comments and archived
  small-budget documentation for wording made inaccurate. Documented signed
  milliseconds in `docs/config/TRAINING.md`; no second formatting rule needed
  changing for this scope.

## Merge verification

- Remote CI and routine code review remain pending.

## Remaining risks and skipped checks

- Optional Discovery verification was skipped by the gate because its native
  library was absent; the gate reported 55 ignored tests. Independent agent
  reviews were not run under the explicit no-delegation instruction. No other
  known implementation risks remain.
