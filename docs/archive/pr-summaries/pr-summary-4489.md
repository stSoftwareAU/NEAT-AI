## Summary

The tests of the training rules that moved to Rust in #4579 now live in Rust.
TypeScript keeps only what it still does itself: the wire calls, the engine
library's loading and answers, the live-creature adapter, and training through
`trainDir`. No production code changes.

- **New:** `neat-ai/tests/training_lifecycle.rs` replays the 12 recorded runs in
  `test/fixtures/training/cases.json` on the Rust alone, and walks the three
  deadline scenarios with a hand-stepped clock.
- **Gap closed:** `library.rs` (what the engine library can do) and the choice
  of compacted copy had no Rust tests. They do now.
- **Dropped:** 38 TypeScript tests, each listed below with what covers it. Two
  were added.
- **Version:** 9.1.145.

This is the second of the issue's two PRs. What remains is CI on this pull
request.

Part of #4489

## Spec

### Intent and Rationale

- A rule is tested beside its one owner, so a native Rust caller is protected
  without going through Deno.
- A TypeScript test stays where only it can see a mistake: a wrong field name on
  the wire, or a wrong edit to the live creature.

### Essential Design Decisions

- The deadline tests in `test/architecture/training/` stay, because the issue's
  Failure Detection section asks for them there.
- `TrainingLifecycleParity.ts` stays until the TypeScript runtime retires
  (#4458). It is the only test that runs the recorded cases through `trainDir`
  and the real engine.
- The Rust replay takes the learning rates and scales from the recorded request:
  core resolves them, and the crate's core revision has no resolver for them.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@e759c2293a53,
  milestone/4456-move-the-training-and-tuning-steps-to-rust@8625c5803d7b — since
  2026-12-28T07:09:25Z (issue opened) — 16 overlapping, 0 cited by an owner, 1
  delivered by this issue — INCOMPLETE (seven files named without a directory).
  Classification: **partially superseded**: #4579 (`8625c5803d7b`) delivered the
  implementation, and this is the remaining test move. The seven were checked by
  full path on both branches: only #4521, #4535 and #4579 touched them, and all
  three are in this branch.
- No written maintainer sign-off for the removal in #4579 was found on #4489,
  #4449 or #2341. This PR removes no TypeScript implementation.
- In the `mae_cost` recording, the engine's journal gives `beforeMse` as an MSE
  and `afterMse` as an MAE. An older engine that accepts no epoch would
  therefore have an MSE reported as its error. The TypeScript before #4579 read
  it the same way, so nothing is changed here.

## Evidence

Run on Linux with both engines built from CI's pins by
`scripts/native_engine.sh`.

| Check                                                                       | Result                                      |
| --------------------------------------------------------------------------- | ------------------------------------------- |
| `./quality.sh`, whole gate, at `eaf3dc26`                                   | 9,937 passed, 0 failed, 43 ignored          |
| `./quality.sh --lint-only` and `--check-only`, final code                   | passed                                      |
| `cargo clippy --release --locked --all-targets -- -D warnings`, `cargo fmt` | clean                                       |
| `cargo test --release --locked`                                             | 120 passed, 0 failed (22 new)               |
| `scripts/parity-gate.sh --skip-sync`                                        | passed; its Deno step 327 passed, 1 ignored |
| `./build.sh --verify-only`                                                  | bundle matches its pin                      |
| The test list of `native-backprop.yml`, both real engines                   | 105 passed, 0 failed, 1 ignored             |
| Focused suite: training, deadline, worker results                           | 334 passed, 0 failed, 1 ignored             |

- The whole gate ran before the two review fixes. Those change tests only, and
  every later row was run after them.
- The one ignored training test is `seeded_random_draws` on the real engine: its
  seed is a random draw. It is replayed from the recording instead.
- The other 42 ignored tests need the Discovery library or a GPU, neither of
  which this host has.

**Parity tolerance:** 1e-6 on the error, 1e-5 on each weight and bias, against
the real engine. The recorded replays compare exactly.

**Pins, unchanged:**

| Part                                       | Revision                                   |
| ------------------------------------------ | ------------------------------------------ |
| NEAT-AI-core, `neat-ai` crate              | `38b42af23956cc8f68bd9362502752336d3ca876` |
| NEAT-AI-core, WASM bundle                  | `f6ac8e954e66f5efd280c44905bca17dd665a518` |
| NEAT-AI-Backpropagation, current (v0.1.74) | `038b3a25625dfc0ef08e449fd8978603469f6820` |
| NEAT-AI-Backpropagation, legacy (v0.1.49)  | `f444bc4c1d73c088e8ec1188252df6da4501efca` |
| NEAT-AI-scorer, for the local gate only    | `32c69c02a74d31f3f9147db72c8e9b3faab151cc` |

The figures above were recorded on these pins. A later merge of `Develop` moved
the `neat-ai` crate to NEAT-AI-core `v0.50.13`, which contains `38b42af2`.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — From the same creature, corpus, options and recorded draws, the Rust
  lifecycle reaches the reference error within the existing parity tolerance and
  preserves the selected best creature and trace. Capture reference fixtures
  before deleting remaining TS logic. — evidence:
  `test/architecture/training/TrainingLifecycleParity.ts` and
  `neat-ai/tests/training_lifecycle.rs` pass on the fixtures captured before
  #4579 — reviewer: met
- **met** — Deterministic clock/deadline tests cover already-expired input,
  expiry during productive training and expiry during finalisation. The call
  stops and saves/returns the best valid creature; if no measurement completed,
  preserve the current unmeasured-result contract rather than fabricating an
  error. — evidence: `expiry_during_training_keeps_the_best_measured_weights`,
  `expiry_during_finalisation_starts_no_later_stage` and
  `expiry_before_any_measurement_makes_no_error_up` in
  `neat-ai/tests/training_lifecycle.rs`;
  `test/architecture/training/RustTrainDirDeadline.ts` and
  `test/architecture/training/DeadlineFinalisationStages.ts` — reviewer: met
- **met** — A worse final epoch cannot overwrite the best result; frozen
  neurons, output weights, target error, trace data and metadata survive. —
  evidence: `the_best_epoch_is_kept_when_later_ones_are_worse` and
  `synapse_tags_find_their_way_back_to_the_same_synapse` in
  `neat-ai/tests/training_lifecycle.rs`; the recorded case
  `worst_epoch_last_keeps_everything` through `trainDir` — reviewer: met
- **met** — Existing `test/architecture/training/` tests and
  `test/NEAT/PerTaskTrainingTimeout.ts`, `TrainingTaskDeadlineImmutable.ts`,
  `StuckTrainingTaskCancelled.ts`, plus worker timeout-result tests pass against
  Rust. — evidence: focused suite, 334 passed, 0 failed — reviewer: partial —
  reason: the reviewer could only read, not run tests; the run above is the
  proof it asked for
- **partial** — Extend the parity gate to include deterministic training
  fixtures; `native-backprop.yml` and the native deadline probe pass. Use an
  integration/probe for wall-clock responsiveness, not timing assertions in unit
  tests. — evidence: the gate, the workflow's test list and the probe
  (`test/architecture/training/NativeDeadlineIntegration.ts`) pass locally —
  reviewer: partial — reason: CI not yet verified — remaining:
  merge-verification-only

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — do not weaken tests: no deterministic test showed that a
  partial measure's figure is never the error — evidence:
  `test/architecture/training/RustTrainDirDeadline.ts:483` — reason: fixed in
  this diff by `a_partial_measures_figure_is_never_the_error` in
  `neat-ai/src/calls/training.rs`, seen to fail when the figure is used
- **violation** — do not weaken tests: a library that lists modes without
  `ordinary` was no longer refused through `trainDir` — evidence:
  `test/architecture/training/RustTrainDirOrdinary.ts:97` — reason: fixed in
  this diff; the case is back, seen to fail when the check is loosened
- **clean** — dummy tests, "how" tests, refusals assert their own reason, no
  timing or environment changes in tests, no test-only members, docs change with
  the code, Australian English, commit safety, secret redaction

The reviewer's optional points on `neat-ai/tests/training_lifecycle.rs`,
`neat-ai/tests/common/mod.rs` and
`test/architecture/training/TrainingTeardown.ts` were taken too.

## Test Plan

Rust tests are in the `neat-ai` crate. Those named by module are beside the code
in `neat-ai/src/training/`; the wire tests are in
`neat-ai/src/calls/training.rs`.

### Dropped tests

Every one was dropped because the rule it checked is Rust's and is tested there.

| Dropped from                                              | Test                                                                            | Now covered by                                                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `test/architecture/training/TrainingTimeout.ts` (deleted) | all six `computeTimeoutTS` cases                                                | `settings.rs` `the_earlier_time_limit_wins`; the call itself by `test/NEAT/TrainingTaskDeadlineImmutable.ts`                        |
| `test/architecture/training/TrainingSetup.ts`             | target error, iterations and sample rate limits (3)                             | `settings.rs` `what_is_left_out_takes_its_default`, `what_is_asked_for_is_held_to_its_limits`; `NaN` by a new test in the same file |
| `test/architecture/training/TrainingTeardown.ts`          | four `alignTrace` role cases                                                    | `trace.rs`, one test per rule; applying the rows by one new test in the same file                                                   |
| `test/architecture/training/RustTrainDirDeadline.ts`      | relative budget forwarded, with and without a hard deadline (2)                 | `a_run_stops_at_the_earlier_of_its_two_limits`; the wire field by "prepareTraining applies options" in `TrainingSetup.ts`           |
| same                                                      | five `prepareTraining` timeout cases                                            | `settings.rs` `the_earlier_time_limit_wins`; the wire by the two kept `prepareTraining` tests in `TrainingSetup.ts`                 |
| same                                                      | the error tag is carried                                                        | "the error tag wins over the untrained-error tag" in the same file, and the recorded `expired_deadline` case                        |
| same                                                      | the literal "undefined" tag gives `NaN`                                         | `outcome.rs` `the_error_tag_comes_before_the_untrained_one`; `NaN` by the no-tag test in the same file                              |
| same                                                      | a partial measure never supplies the error                                      | `a_partial_measures_figure_is_never_the_error` (wire)                                                                               |
| `test/architecture/training/RustTrainDirBridge.ts`        | the options production trains with are taken                                    | `refusal.rs` `the_boundaries_are_accepted`, and the 12 recorded runs                                                                |
| same                                                      | async refusals for ConstantCost, dropout, Muon, recurrent and feedback loop (5) | the sync test of every reason in the same file; both entries share one check, and HINGE and SPARSE stay async                       |
| `test/architecture/training/RustTrainDirCost.ts`          | async refusal of MAE on an old library                                          | the sync test in the same file; `library.rs` `a_cost_the_library_does_not_advertise_is_refused`                                     |
| `test/architecture/training/RustTrainDirOrdinary.ts`      | refusal with no capabilities, and with version 2 (4)                            | the capability parser and direct-call tests in the same file; `library.rs` `only_the_ordinary_trainer_can_be_asked_for_by_name`     |
| `test/architecture/training/RustTrainDirTargetError.ts`   | an unset target error sends 0.05                                                | `settings.rs` `what_is_left_out_takes_its_default`; sending it by the set-value test in the same file                               |
| `test/compact/CompactCreatureVariants.ts`                 | the safe copy is kept on a lower or equal score                                 | `finalisation.rs` `the_aggressive_copy_is_chosen_only_when_it_scores_higher`                                                        |
| `test/architecture/NewbornGrace.ts`                       | malformed tag; oversized budget (2)                                             | `grace_answers_for_each_tag_in_turn` (wire)                                                                                         |

### New Rust tests

- `neat-ai/tests/training_lifecycle.rs` (10): the request each recorded run asks
  for, how its answer is read, the best epoch kept, an older engine's journal,
  synapse tags, the earlier of two limits, and the deadline scenarios.
- `library.rs` (6): each refusal with its whole message, which comes first, and
  what is accepted.
- `finalisation.rs` (2): the choice of compacted copy, and when a lineage ages.
- Wire tests (4): `training.grace`, `training.compactChoice`,
  `training.libraryRefusal` and the partial measure.
- `settings.rs` and `outcome.rs` gained rows for a zero budget and missing tags.

By-position matching of synapse tags was tried and made
`synapse_tags_find_their_way_back_to_the_same_synapse` fail.
