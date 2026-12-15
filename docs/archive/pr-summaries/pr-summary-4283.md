## Summary

Generation-0 seed finalisation no longer blocks the event loop in one
synchronous batch. `Neat.populatePopulation` and
`Neat.finaliseDeferredWarmupSeeds` now finalise one creature at a time, in a new
private helper `finaliseCooperatively`. Before each creature it checks admission
and yields through the run's `EvolutionWork` (`continueEvolution`). It then
reports `operation=seed-finalise progress=i/n`, so a watchdog breach names the
batch rather than `population-repair`, and returns `false` once the run is
abandoned.

The closing GRQ log can only come from a release. Part of #4283.

## Spec

### Intent and Rationale

- `finaliseExactZero` is a full export → WASM `compact_creature` → parse round
  trip, about 0.5 s per creature at 13k neurons (as measured in the issue). The
  loop over every import plus the seed held the thread for its whole length, and
  no operation was reported, so the stale `population-repair` label took the
  blame.
- Reusing `continueEvolution` and `EvolutionWork.report` (the #4230 mechanism)
  puts the batch on the same yield, abandon and label path as the rest of
  generation construction, with no new mechanism.

### Essential Design Decisions

- Both batches share one helper, so the imported-seed batch and the deferred
  warm-up batch cannot drift apart. `finaliseDeferredWarmupSeeds(work)` takes
  the work controller as a required parameter and returns `Promise<boolean>`.
- When `populatePopulation` is abandoned during the batch, it marks the phase
  `untracked` and returns before deduplication. This mirrors its existing
  abandon return after `mutateAsync`.
- `evolve` marks the phase `untracked` after the deferred batch, so the
  `seed-finalise` label does not stay up over the pre-fitness work. If the batch
  returned `false` (or the abandon epoch moved), `evolve` leaves the generation
  there, before `enterInFlightPhase` creates a fresh abort signal that would not
  inherit the cancellation and before fitness can start on an unscored
  population during teardown. It returns the abandoned-generation result marked
  `constructionAbandoned`, so `evolveDir` and `evolveRL` do not bank it. A
  pre-fitness abandon can meet a population with no scored creature (a resumed
  warm-up run), so `abandonedGenerationResult` is given a snapshot from
  `preFitnessAbandonSnapshot`, which never asserts a score: the best scored
  member (a tie keeps the previous champion), else the previous champion, else
  the first member unscored. The live population is only read. The deferred list
  is cleared before the batch runs, so an abandoned batch drops the remaining
  seeds. That is safe because an abandoned run is ending.
- The optional TypeScript pre-check ("Consider a cheap TypeScript pre-check")
  was considered and not added. `exactZero` also repairs non-finite values, so a
  TS scan would restate NEAT-AI-core's zero-edge rule, which #4266 keeps in core
  alone. The yield fixes the stall without it.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@a566120ef0b9 — since
  2026-12-15T09:06:53Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE. The one overlapping commit, `4d968411`
  (#4287, Issue #4281), only skips the repeat `fix()` on repaired clones. It
  does not touch the finalisation batch. A `gh api` query found no `INTENT.md`
  commits since the issue opened. The NOT-checked entries are a log file and
  bare names, not repository files. Classification: **actionable**.
- The native `libneat_ai_backpropagation` is not installed in this sandbox, so
  the full `./quality.sh` stops at its preflight, and `evolveDir` tests that
  train fail with `RustTrainDirError` on base and head alike.

## Evidence

This is a backend-only change. The tests below drive the real
`Neat.populatePopulation` and `Neat.finaliseDeferredWarmupSeeds` with the
committed `europa.json` fixture, which carries an exact-zero edge, and an
injected clock.

```mermaid
flowchart LR
    C["clone loop<br/>(population-repair)"] --> B{"for each import + seed"}
    B --> Y["continueEvolution(work)<br/>yield + abandon check"]
    Y -->|abandoned| X["markPhase(untracked)<br/>return"]
    Y --> R["report seed-finalise progress=i/n"]
    R --> F[finaliseExactZero]
    F --> B
    B -->|done| D[deduplication]
```

In `evolve`, the deferred batch has the same exit: an abandoned batch returns a
`constructionAbandoned` result before fitness starts.

## Reproduction

- **symptom** — on portfolio@Mac-Ultra-M2 (9.1.9), generation 0 blocked the
  event loop with no heartbeat, and the breach line blamed
  `activeOperation=operation=population-repair generation=0 progress=1/1 neurons=13192 synapses=63857`.
- **status** — `partial` — reason: the missing yield, abandon check and label
  were reproduced red then green. On the unfixed code the new tests failed:
  `[ "1/4", "2/4", "3/4", "4/4" ]` was expected and `[]` was seen (no
  `seed-finalise` label, so nothing names the batch). The abandon test likewise
  expected `[ "1/4", "2/4" ]` and saw `[]`. The deferred test expected `false`
  and saw `undefined`. All three pass on the head. The 304 s field stall was not
  reproduced at fleet size, and the issue itself marks its attribution to this
  batch as inferred.
- **regression test** —
  `test/NEAT/SeedFinalisationYields.ts::populatePopulation yields between imported creatures and labels each one (Issue #4283)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The seed finalisation batch yields between creatures through the
  run's `EvolutionWork` (`continueEvolution`) and stops when the run is
  abandoned. The same goes for `finaliseDeferredWarmupSeeds`. — evidence:
  `src/NEAT/Neat.ts` (`finaliseCooperatively`),
  `test/NEAT/SeedFinalisationYields.ts::an abandoned run stops seed finalisation mid-batch (Issue #4283)`,
  `test/NEAT/SeedFinalisationYields.ts::finaliseDeferredWarmupSeeds labels each deferred seed and stops when the run is abandoned (Issue #4283)`
  — reviewer: met
- **met** — Each creature reports its own operation, e.g.
  `seed-finalise progress=12/28`, so a breach names the real work. — evidence:
  `test/NEAT/SeedFinalisationYields.ts::populatePopulation yields between imported creatures and labels each one (Issue #4283)`
  — reviewer: met
- **met** — Consider a cheap TypeScript pre-check that skips the WASM round trip
  when a creature has no exact-zero edge. — evidence: Essential Design Decisions
  above — reviewer: missing — reason: the reviewer noted no recorded decision.
  The item asks for consideration, conditional on core staying the single owner
  (#4266). It was considered and declined for that reason, and the decision is
  recorded here.
- **met** — Regression test that would have caught this: `populatePopulation`
  with several imported creatures and an injected clock/yield asserts at least
  one yield between imported creatures and a distinct operation label for each.
  A second case abandons the run mid-batch and asserts that the remaining
  creatures are not processed. — evidence: `test/NEAT/SeedFinalisationYields.ts`
  (all three tests) — reviewer: partial — reason: the reviewer's gap was a `< 4`
  bound that would also pass on a yield between the last import and the seed.
  Fixed in this diff: the bound is now `< 3`, which requires a task turn between
  two imported creatures.
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release that gets past generation-0 seeding with no stall attributed
  to seed finalisation. — reviewer: missing — reason: external: it needs a
  NEAT-AI release with this change, run as a sampler Learn loop on
  portfolio@Mac-Ultra-M2. The log is then quoted on the issue, checking that no
  breach line names `operation=seed-finalise`.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — Reviewed against `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`;
  the repository has no `CODING-STANDARDS.md`. No violations. The reviewer
  checked the new helper, both batch methods, the abandon return in
  `populatePopulation`, the `evolve` call site and the new and edited tests. It
  also checked these review-enforced rules:
  - neuron and creature UUID invariants
  - `semanticVersion` stability
  - no numeric ids on a wire
  - no TS fallback for a core-owned operation (principle 7)
  - logging through `getLogger()`
  - no timing APIs and no `Deno.env` mutation in tests
  - what-not-how tests
  - Australian English
  - TDD red first

  Two of its optional notes, the stale `seed-finalise` label in `evolve` and the
  undocumented drop of deferred seeds on abandon, are addressed in this diff
  (`src/NEAT/NeatEvolution.ts`, `src/NEAT/Neat.ts`).

## Test Plan

- New `test/NEAT/SeedFinalisationYields.ts`:
  - **Yield and labels:** three europa imports plus a seed, with a fake clock
    that advances 20 ms per read. It asserts the labels `1/4`…`4/4`, each naming
    the creature (`neurons=`). A timer queued at label 1 must run before label
    3, which proves a task turn between imported creatures. Every import must
    still be finalised.
  - **Abandon:** the abandon epoch is bumped at `progress=2/4`. Only `1/4` and
    `2/4` are reported, imports 1–2 are finalised, and import 3 keeps the
    exact-zero edge it was checked to carry before the call.
  - **Deferred batch:** an abandon at `1/3` returns `false` and leaves the
    seed's zeroed edges. The control with no abandon returns `true`, reports
    `1/3`…`3/3` and finalises the seed.
  - **Through `evolve`:** a run abandoned at the first `seed-finalise` label of
    the lock-lifting generation settles with `constructionAbandoned`, never
    enters the `fitness` phase, leaves the population members and order
    untouched, leaves every creature unscored, and keeps the seed's zeroed
    edges.
- Edited `test/NEAT/SeedWarmupFinalisation.ts`: only the two calls changed, to
  `await neat.finaliseDeferredWarmupSeeds(neat.evolutionWork("untracked", neat.abandonEpoch))`
  for the new signature. No assertion changed, and the kept/finalised checks
  still depend on the #4267 deferral.
- Red on base: with the unfixed source, `deno test -A --no-check` on the new
  file gave `FAILED | 0 passed | 3 failed`, as quoted under Reproduction. The
  `evolve` test, added after review, fails without the `evolve` guard
  (`No fittest creature score found`: fitness is reached on an unscored
  population) and passes with it.
- Head:
  - `SeedFinalisationYields.ts`, `SeedWarmupFinalisation.ts`,
    `PopulationSeedFinalisesExactZero.ts`, `PopulatePopulationSingleRepair.ts`,
    `NeatPopulatePopulation.ts`, `NeatPopulateShallowClone.ts` and
    `SeedWarmupAccumulation.ts` (all under `test/NEAT/`) gave
    `ok | 31 passed | 0 failed`. A separate run of `SeedFinalisationYields.ts`,
    `SeedWarmupFinalisation.ts`, `PopulationSeedFinalisesExactZero.ts` and
    `EvolveAbandonedAfterFitness.ts` (the existing fitness-abandon path) gave
    `ok | 11 passed | 0 failed`.
  - `test/NEAT/WarmupObservability.ts::WarmupObservability: lock-lift transition logs exactly once per run`
    passes. It drives `evolve` through the changed `NeatEvolution` call. The
    file's two other tests fail with `RustTrainDirError` because the native
    trainer is absent.
  - `deno test -A --no-check test/NEAT/` gave `FAILED | 67 passed | 3 failed`.
    The three failures were
    `test/NEAT/AbandonedCommitKeepsPreviousPopulation_test.ts`,
    `test/NEAT/EvolveAbandonedTrainingResultDiscard_test.ts` and
    `test/NEAT/OverrunEnforcement.test.ts`, all with `RustTrainDirError`. They
    fail identically on `origin/Develop`.
- `./quality.sh --lint-only` and `./quality.sh --check-only` both exit 0 on the
  head.

<!-- vibe-quality-gate-skipped reason="./quality.sh stops at its preflight: native libneat_ai_backpropagation is not installed in this sandbox (environmental). The lint-only and check-only stages and the targeted suites above were run instead" -->

Not done or not checked:

- The test stage of the full `./quality.sh`. Also not run: any `evolveDir` test
  that needs the native trainer.
- The GRQ closing log, and whether the 304 s field stall was this batch
  (external, see above).
- No test asserts the `markPhase("untracked")` label clearing after a
  non-abandoned deferred batch in `evolve`. The lock-lift test only shows that
  path runs.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
