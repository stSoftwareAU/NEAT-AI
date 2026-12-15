## Summary

The `main loop stalled` line now names the operation in flight. It carries
`activeOperation=` (the same field as the breach line) and also the operation
that ran longest since the previous heartbeat. Generation construction no longer
runs `fix()` twice on a mutated seed clone. Measured at 13,192 neurons and
63,857 synapses, `fix()` costs about 750 ms. It was the slow step in mutation,
and `populatePopulation` repeated it on every clone that `repairAfterMutation`
had already fixed. A new benchmark times each step at that size, and the timings
are posted on the issue. The closing field log from portfolio@Mac-Ultra-M2 needs
a release, so this PR is Part of #4281.

## Spec

### Intent and Rationale

- `Mutator.repairAfterMutation` publishes `repair-export`, `repair-fix` and
  `repair-compile` one after another with no yield. A stall line that shows only
  the latest label would therefore blame the compile probe for a slow `fix()`.
  The stall line therefore also prints
  `longestOperationMs=<ms> longestOperation=<detail>`, worked out on the main
  thread by `createOperationTracker` in `src/NEAT/EventLoopWatchdog.ts`.
- The skip only applies to a clone whose batch ended in a successful repair that
  was not reverted. `repairAfterMutation` already ran `fix()` on it with the
  same forward-only rule that `populatePopulation` would use.

### Essential Design Decisions

- `Mutator.wasRepairedByLastBatch` is backed by a `WeakSet`. The entry is
  cleared at the start of each creature's batch and added only inside the final
  `if (changed)` block. A failed repair and an MCMC rejection both set
  `changed = false`, so a reverted creature is still fixed by
  `populatePopulation`.
- An unmutated clone, or one whose operators all declined, still goes through
  `populatePopulation`'s `fix()`. That pass is what applies Issue #2302's
  forward-only repair.
- `createHeartbeatBeat` takes a required `readOperations` dependency and reads
  the window on every tick, stall or not. Each window therefore spans one
  heartbeat interval. The shared-memory `activeOperation` the Worker reads at
  breach is unchanged.
- Line format:
  `…; phase now: <phase>; longestOperationMs=<ms> longestOperation=<detail|untracked>; activeOperation=<detail|untracked>`.
  The milliseconds come before the free-text detail, and `activeOperation` comes
  last, as on the breach line.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@f782cdfc089d — since
  2026-12-15T03:06:17Z (issue opened) — 4 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. The four commits
  remove `customCost`, the surrogate experiment and two recorders from
  `src/NEAT/Neat.ts`. None of them touches `populatePopulation`'s repair loop or
  the stall line.
- `finaliseExactZero` over the imports in `populatePopulation` is #4283's
  subject (open), and this PR leaves it alone.
- The native `rust_scorer` and `libneat_ai_backpropagation` are absent from this
  sandbox, so the full `./quality.sh` stops at its preflight.
- The per-step timings are posted on the issue:
  <https://github.com/stSoftwareAU/NEAT-AI/issues/4281#issuecomment-7732883784>.

## Evidence

Backend-only change. Per-step timings from
`bench/GenerationStepsLargeCreature.ts` (13,192 neurons / 63,857 synapses).
These were taken on a shared, parallel Linux host and are indicative only:

| Step                                                          | Avg                       |
| ------------------------------------------------------------- | ------------------------- |
| `shallowClone`                                                | 3 ms                      |
| `CreatureUtil.makeUUID`                                       | 36 ms                     |
| `exportJSONUnchecked`                                         | 9 ms                      |
| `fix({ forwardOnly: true })`                                  | 755 ms                    |
| `runProducerCompileProbe`                                     | 42 ms                     |
| `AddNeuron` / `AddConnection` / `SubConnection` / `ModWeight` | 35 / 5 / 289 / 1 ms       |
| `Mutator.repairAfterMutation`                                 | 776 ms                    |
| `Offspring.breed`                                             | 544 ms                    |
| `populatePopulation` (4 members, `mutationRate: 1`)           | 5.0 s before, 3.0 s after |

The "before" figure was taken by running the same bench with `src/NEAT/Neat.ts`
restored from `f782cdfc`.

```mermaid
flowchart LR
    C[shallowClone seed] --> M[mutateAsync batch]
    M -->|changed| R[repairAfterMutation: export, fix, compile probe]
    R -->|ok, not reverted| W[wasRepairedByLastBatch = true]
    M -->|unmutated / declined / reverted| P[populatePopulation fix]
    W --> Push[push to population]
    P --> Push
```

## Reproduction

- **symptom** — the `main loop stalled` line named only the generation and the
  phase, so a 12–141 s stall could not be traced to a step. Each mutated seed
  clone ran `fix()` twice.
- **status** — `partial` — reason: the stall-line half was observed red then
  green. The new tests failed to type-check against the base code (no operation
  input existed), and the base line format carries no `activeOperation`. The
  12–141 s field freeze itself was not reproduced. Only its per-step cost was
  measured, on an idle host rather than the loaded Mac.
- **regression test** —
  `test/NEAT/EventLoopWatchdog_test.ts::createHeartbeatBeat: a stall names the active operation (Issue #4281)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The main-thread stall line names the active operation (e.g.
  `activeOperation=repair-compile …`), as the breach line already does.
  Regression test: a stall reported through `createHeartbeatBeat` with an
  operation set includes that operation. — evidence:
  `test/NEAT/EventLoopWatchdog_test.ts::createHeartbeatBeat: a stall names the active operation (Issue #4281)`
  — reviewer: met
- **partial** — Per-step timings for one mutation and one breeding on a
  synthetic creature of ~10.6k neurons and ~64k synapses (clone, operator, UUID
  hash, export, `fix()`, compile probe), recorded on this issue, so the slow
  step is measured rather than guessed. — evidence:
  `bench/GenerationStepsLargeCreature.ts`, issue comment 7732883784 — reviewer:
  partial — reason: mutation is broken into its steps, but breeding is timed
  only as a whole (`Offspring.breed`, 544 ms); no per-step breeding breakdown is
  in the bench
- **partial** — The slow step is made cheaper, split, or moved off the main
  thread. Add a benchmark or bounded test at that creature size. — evidence:
  `src/NEAT/Neat.ts` (`populatePopulation` skips the repeated `fix()`),
  `bench/GenerationStepsLargeCreature.ts::populatePopulation (4 members, mutationRate 1) at 13,192 neurons`
  (5.0 s → 3.0 s) — reviewer: partial — reason: only the redundant second
  `fix()` per repaired clone is removed; `fix()` itself (about 755 ms) and
  `repairAfterMutation` (about 776 ms) are no cheaper, not split, and still on
  the main thread, and breeding is unchanged
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release where generation 0 on ≥10k-neuron creatures completes with
  no `main loop stalled` line of 10 s or more. — reviewer: missing — reason:
  external: needs this change released and a sampler run on
  portfolio@Mac-Ultra-M2. The log must be quoted on the issue by whoever triages
  that host's production logs.
- **unrequested** — `longestOperationMs=` / `longestOperation=` in the stall
  line, with `createOperationTracker` and `MainLoopOperations` — reviewer:
  unrequested — reason: operation labels are published in synchronous bursts, so
  `activeOperation` alone names the wrong step; the issue's goal is that the
  slow step is named
- **unrequested** — the required `readOperations` dependency added to the
  `createHeartbeatBeat` callers in `test/NEAT/FineTuneCooperative.ts` and
  `test/NEAT/FineTuneEvolveDirFakeClock.ts` — reviewer: unrequested — reason:
  these are mechanical wiring of the new required input; no assertion changed

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — "What tests vs How tests" (`AGENTS.md` §Testing): the first
  version of the new test counted `repair-fix` / `population-repair` labels,
  which asserts how often an internal step ran — evidence:
  `test/NEAT/PopulatePopulationSingleRepair.ts:56` — reason: fixed in this diff.
  The tests now assert outcomes: repaired clones are already fixed, and
  unmutated and mutated clones come out forward-only. The cost saving is
  measured in `bench/GenerationStepsLargeCreature.ts`.
- **clean** — reviewed against `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`
  (this repository has no `CODING-STANDARDS.md`). Checked: no timing APIs in
  unit tests (review-enforced); performance kept in `bench/` (review-enforced);
  no `Deno.env` mutation; logging policy; Australian English (review-enforced);
  creature UUID provenance (Issue #3843); the Issue #2302 forward-only rule;
  neuron UUID and semantic version invariants; no TS fallback; named tests
  exist. Changed expectations in existing watchdog tests still fail without the
  new code.

## Test Plan

- `test/NEAT/EventLoopWatchdog_test.ts`:
  - New tests:
    `createHeartbeatBeat: a stall names the active operation (Issue #4281)`,
    `createHeartbeatBeat: the longest operation since the last heartbeat is named, not the latest`,
    `createOperationTracker: ties keep the earlier operation`, and
    `createOperationTracker: an empty published operation is reported as longest empty, and takeWindow resets`.
  - Edited tests: the four `describeMainLoopStall` tests and
    `createHeartbeatBeat: stores the arm-time heartbeat…`. Each still asserts
    the full exact line, except the below-threshold case, which still asserts
    `undefined`. The only change is the new suffix the issue requires. Every
    gap, generation and phase assertion is kept.
  - `EventLoopWatchdogStall: a busy loop logs a stall line naming the generation and the phase`
    now publishes `operation=busy-loop-4281`. It asserts that the operation
    appears as both `activeOperation=` and `longestOperation=` in a real child
    process, which covers the `setPhase` → tracker wiring in
    `armEventLoopWatchdog`.
- `test/NEAT/FineTuneCooperative.ts` and
  `test/NEAT/FineTuneEvolveDirFakeClock.ts` only pass the new `readOperations`
  input. No assertion changed.
- `test/NEAT/PopulatePopulationSingleRepair.ts` (new):
  - "a clone repaired by its mutation batch is already fixed": a further `fix()`
    changes nothing, with a control that at least one clone differs from the
    seed.
  - "unmutated clones still go through fix() and come out forward-only (Issue
    #2302)" and "a mutated, repaired clone comes out forward-only".
  - These pin the outcomes the skip must preserve and are expected green on the
    base code. The cost change itself is evidenced by the bench above, as the
    repository's testing rules require.
- On the head: the watchdog, fine-tune, populate and `Mutator*` suites, plus
  `NeatPopulatePopulation.ts`, `NeatPopulateShallowClone.ts`, `SeedWarmup*.ts`,
  `PopulationSeedFinalisesExactZero.ts`, `EvolveBreedingPhaseMarks_test.ts`,
  `EvolveRunWatchdogSuspension_test.ts`, `NeuronUuidStability.ts` and
  `SemanticVersionStability.ts`: `ok | 208 passed | 0 failed`. The
  `RustTrainDirError` lines printed during the run are logged by mock workers
  because the library is missing here, and no test failed on them.
- `./quality.sh --lint-only` and `./quality.sh --check-only` on the head: both
  exit 0.

<!-- vibe-quality-gate-skipped reason="./quality.sh stops at its preflight: the native rust_scorer is not installed in this sandbox (environmental). The lint-only and check-only stages and the targeted suites above were run instead" -->

Not done or not checked:

- The full `./quality.sh` test stage, and any `evolveDir` test needing
  `libneat_ai_backpropagation`.
- The field closing log (external, above).
- Breeding cost (about 0.5–0.9 s per child at this size) and the cost of `fix()`
  itself are unchanged, so criterion 3 is `partial`. No single main-thread step
  is shorter; only the repeated `fix()` is gone.
- Breeding is timed only as a whole, with no per-step breakdown in the bench, so
  criterion 2 is `partial`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
