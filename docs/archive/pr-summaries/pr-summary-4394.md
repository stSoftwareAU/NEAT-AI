## Summary

A training run the native trainer stopped at its deadline no longer runs the
slow, uninterruptible finalisation stages, so it can report `finalised` inside
the watchdog window instead of being cancelled and quarantining its worker.

- No completed epoch and unchanged weights: the input creature is returned as it
  arrived, with the carried error.
- Any other deadline-stopped run: the trained weights are returned without a
  compacted copy. Synthetic pruning through core, `finaliseExactZero`,
  `compactUnused` and `compactVariants` are all skipped.

The closing evidence, a sampler log from the fixed release, is still
outstanding. Part of #4394.

## Spec

### Intent and Rationale

- Issue #4119 checked the clock only between stages, but one stage can outlast
  the 30 s grace on a creature with 13,000 or more neurons. A stage cannot be
  interrupted, so it must not start.
- The trainer reports `timedOut` only after its deadline has passed, so that
  flag alone selects the short path. This replaces the `skipCompaction` option
  and its clock check.

### Essential Design Decisions

- Assumption: `finaliseExactZero` is skipped rather than bounded. An edge left
  at exact zero stays until the mutation or breeding pass finalises it
  (`src/creature/CreatureMutation.ts`, `src/architecture/Offspring.ts`).
- The input creature is returned only when `timedOut` is also true, because only
  a timeout reports `weightsChanged`. Trained weights are never dropped on a
  defaulted `false`.
- Synthetic synapses are disconnected directly (`dropSyntheticProbes`). They are
  edges this run inserted, so removing them cannot orphan an original neuron.
- Runs that finish before their deadline are finalised in full, as before, with
  no time check. They can still overrun; the issue covers deadline-stopped runs.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@b17005cb5169 — since
  2026-12-23T09:03:08Z (issue opened). Classification: **actionable**. Checked
  by hand with `gh api`: no commit since then touches `RustTrainDirBridge.ts`,
  `TrainingTeardown.ts`, `WorkerHandlerBase.ts` or `Neat.ts`, and the repository
  has no `INTENT.md`.
- The trainer's source (`backpropagation/src/train.rs` in
  NEAT-AI-Backpropagation) sets `weights_changed` to `accepted_epochs > 0`, and
  a run that does not time out completes at least one epoch.

## Evidence

Backend only; no visual change. The full `./quality.sh` passed on the final
code: 10021 passed, 0 failed, 45 ignored. The container has no native binaries,
so `libneat_ai_backpropagation` and `rust_scorer` were built from their default
branches outside the checkout and passed in by environment variable.

That gate run moved `@stsoftware/tags` from 1.0.41 to 1.0.42. This change does
not need the bump, so `deno.json` and `deno.lock` are back at the base versions,
and the four edited or added test files passed again on them.

```mermaid
flowchart TD
    R["Native trainer returns"] --> T{"timedOut?"}
    T -- "no" --> F["Full finalisation:<br/>synthetic prune, exact zero, compaction"]
    T -- "yes" --> U{"0 epochs and<br/>weights unchanged?"}
    U -- "yes" --> I["Return the input creature"]
    U -- "no" --> W["Return the trained weights,<br/>no compacted copy"]
    F --> P["phase=finalised"]
    I --> P
    W --> P
```

## Reproduction

- **symptom** — a training task the trainer stopped with 0 epochs and unchanged
  weights still ran the slow finalisation stages, overran deadline + 30 s, and
  had its worker quarantined. Logged as
  `stopped by the native deadline (phase start, 0 epoch(s), weights changed: false, best measure: unmeasured)`
- **status** — `partial` — reason: the tests fail on the unfixed code because
  the stages run on such a result, and pass after the fix; the 13k-neuron
  overrun and the quarantine themselves were not reproduced, and a fake clock
  stands in for the elapsed time
- **regression test** —
  `test/architecture/training/RustTrainDirDeadline.ts::Rust trainDir deadline: 0 epochs, weights unchanged, returns the input creature untouched (Issue #4394)`

With the base branch's `src/` restored, that test and the four weights-changed
tests in the same file fail (19 passed, 5 failed); on the fixed code all 24
pass.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — A native result with `completedEpochs === 0 && !weightsChanged`
  returns the input creature (with `error` carried) without running
  restore/prune/exact-zero/compaction. — evidence:
  `test/architecture/training/RustTrainDirDeadline.ts::Rust trainDir deadline: 0 epochs, weights unchanged, returns the input creature untouched (Issue #4394)`
  — reviewer: met
- **met** — Once a deadline-stopped native run is past `timeoutTS`, finalisation
  does only what is needed to return trained weights; `compactUnused` is skipped
  (not just `compactVariants`), and `finaliseExactZero` is either skipped
  (deferring to the main loop's own pass) or demonstrably bounded. — evidence:
  `src/architecture/training/TrainingTeardown.ts` (`finaliseDeadlineStopped`)
  and the weights-changed tests in
  `test/architecture/training/RustTrainDirDeadline.ts` — reviewer: met
- **met** — Regression test: feed `finaliseTraining` via the RustTrainDirBridge
  path a deadline-stopped native result with 0 epochs / `weightsChanged: false`
  and a stubbed `finaliseExactZero`/`compactUnused` that sleep past
  `timeoutTS + TRAINING_TASK_WATCHDOG_GRACE_MS`; assert the task reports
  `phase: "finalised"` before the watchdog window and neither stub was called. A
  second case with `weightsChanged: true` past the deadline asserts
  `compactUnused` is not called. — evidence:
  `test/architecture/training/DeadlineFinalisationStages.ts::Issue #4394: a timed-out run runs no finalisation stage`
  (both cases; the stubs advance a fake clock, as the repository bans timing
  APIs in tests) — reviewer: met
- **missing** — Closing evidence: a quoted nigel@GRQ-11 (or other 13k+-neuron
  host) sampler log on the fixed release that contains a
  `stopped by the native deadline` line and no
  `finalisation or delivery is incomplete` / `quarantined` line for that task.
  Inspection alone doesn't close this. — reviewer: missing — reason: external:
  after this change is released, an operator with access to the sampler logs
  runs
  `grep -nE 'stopped by the native deadline|finalisation or delivery is incomplete|quarantined' <sampler log>`
  on a log from that release and quotes the matching task's lines on the issue
- **unrequested** — the `stopped by the native deadline` line now ends by saying
  what is returned — reviewer: unrequested — reason: dropping the compacted copy
  stays visible in the log; the phrase the closing evidence searches for is
  unchanged
- **unrequested** — the `skipCompaction` option and the
  `passed the watchdog window` warning are removed — reviewer: unrequested —
  reason: the new path makes both unreachable, so keeping them would leave dead
  code

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — a test named for removing untrained probes asserted only that
  a helper was called — evidence:
  `test/architecture/training/DeadlineFinalisationStages.ts:270` — reason: fixed
  in this diff; it now asserts both probes are absent
- **violation** — tests pinned which internal stages were called — evidence:
  `test/architecture/training/DeadlineFinalisationStages.ts:213` — reason: fixed
  in this diff; they now assert the creature, the compacted copy and the
  reported finish time. The one `called` assertion left is the "neither stub was
  called" check #4394 asks for
- **violation** — two compaction tests asserted only that a copy exists —
  evidence: `test/architecture/training/FinalisationWindow.ts:92` — reason:
  fixed in this diff; they now assert its neurons and synapses
- **clean** — production code, Australian English, docs sweep, named tests
  exist, dead code removed, log levels, creature and synapse identity, no
  secrets or workflow changes. No rule in the repository's own standards is
  marked as enforced by review only

## Test Plan

Run on the final code as part of the full gate; all passed.

- Added `test/architecture/training/DeadlineFinalisationStages.ts`: runs
  `trainDirAsync`, the worker's path, with each stage charged to a fake clock.
  Covers both timed-out outcomes, the same with synthetic synapses, and
  completed-run controls that do run the stages.
- `test/architecture/training/RustTrainDirDeadline.ts`: the "finalisation window
  open/spent" pair expected a compacted copy while the window was open. That is
  obsolete: "`compactUnused` is skipped (not just `compactVariants`)". Its
  replacements assert the returned weights, the log line ending and the late
  warning. A completed run still gets a compacted copy.
- `test/architecture/training/FinalisationWindow.ts`: the `skipCompaction` tests
  went with the option. The compaction controls stay, with stronger assertions,
  and new tests cover newborn grace on both deadline paths.
- `test/architecture/training/ExactZeroFinalisation.ts`: only the removed
  argument changed; every assertion is kept.
- `test/architecture/training/NativeDeadlineIntegration.ts`: unchanged; its
  deadline-capable cases ran against the real trainer.

Branch outcomes: untrained, trained and stopped, completed, with and without
synthetic synapses, and finishing inside and past the window each have a test
above.

Rule owner: `packageTrainingResult` in
`src/architecture/training/RustTrainDirBridge.ts` chooses the path for both
`trainDir` and `trainDirAsync`. No second copy of the rule was found.

Not checked: a real 13,000-neuron creature on a loaded host. Remaining risk: a
run that finishes just before its deadline is still finalised in full and can
overrun.
