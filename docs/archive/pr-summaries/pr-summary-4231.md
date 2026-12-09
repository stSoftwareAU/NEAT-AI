## Summary

The fine-tune phase (`FindTunePopulation.make`) used to run synchronously on the
main thread with no yield and no deadline check. It now uses the same
cooperative scheduler as mutation and deduplication (#4219):

- It yields to the event loop on entry and between fine-tune candidates.
- It stops admitting candidates once the generation is abandoned past the hard
  deadline, or once the run's end time (`endTimeTS`) has passed.
- When a generation is abandoned during fine-tune, `evolve()` returns as soon as
  fine-tune ends, before parent selection and breeding.
- Before each pairing, fine-tune reports operation detail
  (`operation=fineTuneImprovement` or `operation=retry`) to the watchdog.
- The retry step has one implementation, `retryCooperatively` in
  `src/blackbox/Retry.ts`. The synchronous `retry` lost its only production
  caller, so it is removed and its tests (`test/blackbox/Retry.ts`,
  `test/blackbox/BackTrack.ts`) now drive `retryCooperatively`.

Fleet verification (a `[Timing]` line from rocket@GRQ-3 on a fixed release) is
not done yet, and the regression test replaces the issue's wall-clock assertions
with deterministic ones. Part of #4231.

## Spec

### Intent and Rationale

- On rocket@GRQ-3 fine-tune held the event loop for 88–245 s per generation, so
  heartbeats, worker replies and the hard deadline could not run. Making it
  cooperative reuses the 10 ms time-slice scheduler from #4230
  (`continueEvolution`, `Neat.evolutionWork`) instead of adding a separate
  wall-time cap.
- The tuning logic lives in one generator, `fineTuneSteps` in
  `src/blackbox/FineTune.ts`, which yields after each candidate step.
  `fineTuneImprovement` runs it to completion synchronously and keeps its
  callers and results. `fineTuneImprovementCooperatively` runs it through
  `runStepsCooperatively` in `src/NEAT/EvolutionWork.ts`. So the sync and
  cooperative paths share one copy of the rule. `retry` had no caller left once
  fine-tune moved to `retryCooperatively`, so it is removed rather than kept as
  an untested second path.

### Essential Design Decisions

- `fineTuneWork(neat, epoch, now)` in `src/blackbox/FineTunePopulation.ts`
  decides fine-tune admission: closed when the generation is abandoned, or once
  `now() >= endTimeTS` on a run that has a timeout. A generation that started
  before the end time therefore finishes and banks with the candidates it has,
  instead of running into the hard deadline. A run that hits the end time logs
  `[Neat] fine-tune reached the run's end time; kept N candidate(s)`.
- A single candidate (one tune, its `fix()` and UUID hash) is still synchronous.
  The `fineTuneImprovement` call in `src/NEAT/NeatScheduling.ts` (popSize 1, run
  when a trained creature is merged) is unchanged.
- Since fine-tune now yields, a training task scheduled earlier in the same
  generation (`scheduleTraining` runs before fine-tune) can reply and be merged
  in that generation. Before, that was impossible. As a result,
  `test/NEAT/EvolveAbandonedTrainingResultDiscard_test.ts::buildNeat` now sets
  `trainPerGen: 0` and `discoverySampleRate: 0`, so its injected task stays the
  only completed work.
- Issue item 3 asks for a test that busy-waits and asserts that the heartbeat
  never gaps by more than 2 s and that the run ends within
  `timeoutMinutes +
  grace`. AGENTS.md (Testing) forbids timing APIs in `test/`
  files. The test therefore uses deterministic stand-ins, listed in item 3 under
  Acceptance Criteria. AGENTS.md takes precedence over the issue's test design.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@1395c9fbf9a3 — since
  2026-12-08T21:03:08Z (issue opened). The worker's check was not verified. I
  listed the commits myself with
  `gh api "repos/stSoftwareAU/NEAT-AI/commits?sha=Develop&since=2026-12-08T21:03:08Z"`.
  The only one is `1395c9fbf9` (#4232). It touches `src/wasm/WasmPruneNeuron.ts`
  and its exports, not fine-tune or `NeatEvolution.ts`, and the repository has
  no INTENT.md. Classification: **actionable**.
- `./quality.sh` requires a native `rust_scorer`, and this host had none. I
  cloned stSoftwareAU/NEAT-AI-scorer beside the checkout, built it with
  `cargo
  build --release -p rust_scorer`, and passed it with
  `--rust-scorer-bin`. Nothing from that clone is committed.

## Evidence

Backend-only change; no UI files are touched.

```mermaid
sequenceDiagram
    participant E as evolve()
    participant F as FindTunePopulation.make
    participant L as event loop (heartbeat, worker replies, deadline)
    E->>F: markPhase("fine-tune"), await make(..., fineTuneWork)
    loop each candidate step
        F->>L: continueEvolution (10 ms slice)
        L-->>F: heartbeat ticks in phase fine-tune, deadline may abandon
        F->>F: abandoned or past endTimeTS? stop admitting
    end
    F-->>E: accepted candidates
    E->>E: abandoned()? return constructionAbandoned before breeding
```

Issue numbers the diff cites as provenance:

- #4231: Fine-tune runs synchronously on the main thread with no deadline (this
  issue).

## Reproduction

- **symptom** — while fine-tune ran, the main loop was frozen. The stall line
  named the phase before or after fine-tune, never `fine-tune`, and a hard
  deadline abandon during fine-tune did not stop the generation, which went on
  through parent selection and breeding.
- **status** — `verified` — on the unfixed base code both evolve-level tests
  failed:
  `the stall must be attributed to fine-tune: [Neat] main loop stalled for 20000ms (heartbeat every 1000ms) at generation 0; phase at last heartbeat: untracked, phase now: mutation`
  and
  `parent-selection ran after an abandon during fine-tune (phases: fitness, untracked, sort, write-scores, untracked, write-scores, untracked, fine-tune, untracked, parent-selection, result-processing, breeding, untracked)`.
  Both pass after the fix. — reason: the field-scale slowness itself (a
  68k-synapse creature on a contended host) is not reproduced; the tests
  reproduce the event-loop and deadline behaviour on a small creature.
- **regression test** —
  `test/NEAT/FineTuneCooperative.ts::evolve: a heartbeat tick during fine-tune reports a stall in fine-tune`
  and
  `test/NEAT/FineTuneCooperative.ts::evolve: abandonment during fine-tune stops the generation before breeding`.
  Two more pin that `evolve()` hands fine-tune its admission:
  `::evolve: an abandon once a fine-tune pairing has started admits no further pairing`
  and
  `::evolve: a generation past the run's end time admits no fine-tune pairing and still completes`.
  With the `fineTuneAdmission` argument removed from the `ftp.make(...)` call in
  `src/NEAT/NeatEvolution.ts`, both fail
  (`evolve must hand fine-tune its admission, which reports each pairing` and
  `fine-tune kept candidates past the run's end time: ... kept 1 candidate(s)`).

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Fine-tune is bounded. Either make `FindTunePopulation.make`
  cooperative (yield on the same 10 ms slices #4230 uses for mutation, and check
  the abandonment epoch / `endTimeTS` between attempts), or cap its wall time
  per generation and stop adding fine-tuned creatures once the cap is hit —
  evidence:
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make stops admitting candidates once its work is abandoned`,
  `::fineTuneWork: abandons once the run's end time passes`,
  `::evolve: abandonment during fine-tune stops the generation before breeding`,
  `::evolve: an abandon once a fine-tune pairing has started admits no further pairing`,
  `::evolve: a generation past the run's end time admits no fine-tune pairing and still completes`
  — reviewer: met
- **met** — While fine-tune runs, the stall line and the independent watchdog
  report `fine-tune`, not the last heartbeat phase — evidence:
  `test/NEAT/FineTuneCooperative.ts::evolve: a heartbeat tick during fine-tune reports a stall in fine-tune`.
  The independent watchdog reads the phase that `markPhase` writes to shared
  memory (`src/NEAT/EventLoopWatchdog.ts`), and the new `report` calls refresh
  it with operation detail — reviewer: met (the reviewer notes no test drives
  the Worker watchdog's breach line itself)
- **partial** — Regression test that would have caught this: add a test under
  `test/NEAT/` that injects a deliberately slow `fineTuneImprovement`, runs
  `evolveDir` with a short `timeoutMinutes`, and asserts (a) the heartbeat never
  gaps by more than a small bound, (b) the run finishes within
  `timeoutMinutes +
  grace`, and (c) any stall line names `fine-tune` —
  evidence: `test/NEAT/FineTuneCooperative.ts` — reviewer: partial — reason: (c)
  is asserted directly, but no test injects a slow `fineTuneImprovement`, runs
  `evolveDir` with a short `timeoutMinutes`, or asserts (a) a heartbeat-gap
  bound or (b) finishing within `timeoutMinutes + grace`; the yield-counter,
  abandonment and end-time tests stand in for them. AGENTS.md bans timing APIs
  in `test/` files, which explains the gap but does not close it. A
  child-process test (as `test/config/RustScorerOption.ts` does) or a bench
  could still supply it.
- **missing** — Fleet verification: a quoted `[Timing]` line from a rocket@GRQ-3
  sampler Learn on the fixed release showing `fineTune` ≤ a few seconds of
  main-thread time per generation (or the cap firing), and a `[checkin-reserve]`
  line with no overrun — reviewer: missing — reason: this needs a GRQ log from a
  release that contains this change, and no such release exists until this PR
  merges.
- **unrequested** — per-pairing operation detail
  (`work.report("fineTuneImprovement" | "retry", …)`) re-announces `fine-tune`
  to the phase observer; `test/NEAT/EvolveBreedingPhaseMarks_test.ts` now skips
  those repeats before asserting `untracked` — reviewer: unrequested — reason:
  it follows the #4230 pattern so a watchdog breach names the operation in
  fine-tune, supporting item 2.
- **unrequested** — removal of the synchronous `retry` in
  `src/blackbox/Retry.ts`, with `test/blackbox/Retry.ts` and
  `test/blackbox/BackTrack.ts` moved onto `retryCooperatively` (approach-tag and
  abandonment cases added) — reviewer: unrequested — reason: fine-tune's retry
  step must yield, which left `retry` with no caller; keeping one path follows
  principle 7, and `retry` is not exported from `mod.ts`.
- **unrequested** — `docs/TIMEOUTS.md` and `CHANGELOG.md` entries — reviewer:
  unrequested — reason: the repository's docs described fine-tune as
  synchronous, and the behaviour change owes a docs change.
- **unrequested** — `trainPerGen: 0` / `discoverySampleRate: 0` in
  `test/NEAT/EvolveAbandonedTrainingResultDiscard_test.ts` — reviewer:
  unrequested — reason: needed because of item 1. Fine-tune's yields let a
  same-generation training reply arrive before result processing, and the
  parallel gate showed it.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — Reviewed against AGENTS.md and docs/ENGINEERING_PRINCIPLES.md,
  because the repository has no CODING-STANDARDS.md. Areas checked: the logging
  policy (`getLogger` only), Temporal vs Date (`Date.now` used only for elapsed
  time and deadlines), the neuron and creature UUID and semantic-version
  invariants, test conventions (no timing APIs or `Deno.env`, no source greps),
  typed errors, principle 7 (no fallback), and no public API break
  (`FindTunePopulation` is not exported from `mod.ts`). Neither document marks
  any rule as review-only. Each edited existing test still fails without its
  code. The optional notes "favoring", the compaction-step wording in
  `docs/TIMEOUTS.md` and a stale fixture comment are fixed in this diff.

## Test Plan

- Added `test/NEAT/FineTuneCooperative.ts` (9 tests: four evolve-level tests,
  two `FindTunePopulation.make` admission tests, three `fineTuneWork` predicate
  tests). The first evolve-level pair failed on the unfixed code (quoted under
  Reproduction) and passes after the fix. The second pair (abandon after the
  first pairing has started; a generation past the run's end time) fails when
  `evolve()` stops passing `fineTuneAdmission` to `ftp.make(...)`, and passes at
  the head.
- Edited existing tests:
  - `test/blackbox/FineTunePopulationZeroScore.ts`: `make` is now async, so each
    call is awaited, including the one inside the throwing case's `try`. The
    `threw` flag and both of its `assertEquals` calls are unchanged.
  - `test/blackbox/Retry.ts` and `test/blackbox/BackTrack.ts`: both call
    `retryCooperatively` (the removed `retry` was the old target) and now also
    assert the `approach` tag (`retry` / `backtrack`) on every candidate. Two
    new tests in `Retry.ts` cover a work controller abandoned before the first
    candidate (returns `[]`) and part-way (returns only the candidates accepted
    so far, still tagged). With `retryCooperatively` forced to return `[]`,
    `retry` and `backtrack` fail.
  - `test/NEAT/EvolveBreedingPhaseMarks_test.ts`: "the phase after fine-tune
    must be untracked" now skips the repeated `fine-tune` reports before it
    asserts `untracked`, so fine-tune must still be closed with `untracked`
    before any other phase. No assertion is removed.
  - `test/NEAT/EvolveAbandonedTrainingResultDiscard_test.ts`: only the fixture
    options and one comment change. All assertions are unchanged.
- Final head:
  `deno test -A test/NEAT/FineTuneCooperative.ts test/NEAT/EvolveBreedingPhaseMarks_test.ts test/blackbox/FineTunePopulationZeroScore.ts test/NEAT/EvolveAbandonedTrainingResultDiscard_test.ts test/NEAT/GenerationCancellation.ts test/blackbox/Retry.ts test/blackbox/FineTune.ts`
  passed: 28 passed, 0 failed.
- `./quality.sh --rust-scorer-bin=<built rust_scorer>` passed: 10871 passed, 0
  failed, 55 ignored. It ran before the last commit, which changes only comment,
  doc text and the spelling "favouring". The first gate run failed two tests in
  `EvolveAbandonedTrainingResultDiscard_test.ts`; the fixture change above fixed
  them.

- After the verifier round:
  `deno test -A test/NEAT/FineTuneCooperative.ts test/NEAT/EvolveBreedingPhaseMarks_test.ts test/NEAT/EvolveAbandonedTrainingResultDiscard_test.ts test/NEAT/GenerationCancellation.ts`
  passed (22 passed, 0 failed), and `deno test -A test/blackbox/*.ts` passed (98
  passed, 0 failed). `deno fmt`, `deno lint` and `deno check` are clean on the
  changed files.

Not done or not checked: fleet verification (item 4); timing assertions under
real load; a slow-fake `evolveDir` run with wall-clock bounds (item 3).
