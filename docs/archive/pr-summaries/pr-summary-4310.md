## Summary

An evolve run could sit on the one-synapse XOR network (error 0.25) for every
generation because, once the population converged on one tiny network, every
crossover child was a copy of a parent. `Offspring.breed` drops such copies, so
`ParallelBreeding.breedBatch` returned no offspring, and mutation (which only
runs on bred offspring) never ran, so no hidden neuron was ever tried.
`breedBatch` now fills each parent pair whose crossover returned no child with a
clone of that pair's mother, and the normal mutation step changes it. Closes
#4310.

## Spec

### Intent and Rationale

- Standard NEAT keeps mutation-only (asexual) offspring for exactly this case;
  filling the failed crossover slot with a mother clone restores that path
  without changing `Offspring.breed`, whose "no clones" contract other callers
  (`Breed`, the de-duplicator's replacement loop) rely on.
- The fill lives in `breedBatch`, not in `NeatEvolution`, so species quotas
  still decide whose clone fills a slot (the clone is the pair's own mother).

### Essential Design Decisions

- One clone per dispatched pair with no child, so a batch never returns more
  than it dispatched (never more than `count`); an abandoned batch is still not
  filled.
- The clone goes through the existing `safelyPrepareParent` (now exported from
  `src/architecture/Offspring.ts`), so a mother that fails the 4.x validation is
  skipped exactly as crossover skips it; the clone's `score` is deleted so it is
  re-scored after mutation.
- `mutationRate` (default 0.3) still decides whether a clone is mutated; an
  unmutated clone is a duplicate and the existing `DeDuplicator` handles it.
- `BreedingSubPhaseTiming.offspringCount` now counts every offspring the batch
  returned, clones included, so it still equals the returned length; crossover
  timings are unaffected by clones.

### Undiscoverable Facts

- Intent revalidation record: "Intent revalidation: unverified — reviewed
  Develop@b8f178ce2b18 — since 2026-12-17T04:45:20Z (issue opened) — NOT
  verified: `getting_started/hello_neat.ts` is not a file at that path on
  Develop …". The worker's check was unverified (the named file lives in
  stSoftwareAU/NEAT-AI-Examples). Checked by hand with `gh api commits?…&path=`:
  no `INTENT.md` exists; the only commit since the issue opened touching
  `src/breed/ParallelBreeding.ts` or `src/architecture/Offspring.ts` is e33e1a63
  (#4318, stall reporting for #4281), which does not touch this behaviour.
  Classification: **actionable**.
- Reproduced here without the Rust trainer (`trainPerGen: 0`): starting
  `evolveDataSet` from the one-synapse network (weight 0, bias 0.5, `IDENTITY`
  output), seeds 1, 3, 4, 5 and 6 stayed on it for all 1,000 generations; seed 2
  escaped. Instrumenting the loop showed breeding returned 0 of its 35-slot
  budget each generation, so training is not the cause.
- XOR can be solved without a hidden neuron when the output squash is
  non-monotonic (two synapses into a Gaussian-like output); the regression test
  therefore asserts the error leaves 0.25, not that a hidden neuron appears.

## Evidence

```mermaid
flowchart LR
    P[Parent pair] --> X{Crossover child?}
    X -- yes --> K[Keep child]
    X -- "no (clone / failure)" --> C[Clone of mother<br/>score deleted]
    K --> M[Mutation step]
    C --> M
    M --> D[DeDuplicator] --> F[Next generation]
```

Backend-only change; no UI files touched. Before the fix, `breedBatch(6)` on a
two-creature one-synapse genus returned 0 offspring (main thread and worker
path), and the XOR run below ended at error 0.2499999925494889 after 300
generations. After the fix it returns 6 mother clones, and the XOR run reaches
error 0.1993 at generation 11.

## Reproduction

- **symptom** — an XOR run stays on the one-synapse network at error 0.25 for
  every generation
- **status** — `verified` — the regression tests were observed failing against
  the unfixed `ParallelBreeding.ts`/`Offspring.ts` (0 offspring instead of 6;
  error 0.2499999925494889) and passing after the fix
- **regression test** —
  `test/NEAT/XorPlateauEscape_test.ts::an XOR run started on the one-synapse plateau escapes it`

## Test Plan

- Added `test/breed/CloneCrossoverFill_test.ts`:
  - "breedBatch fills a clone-only crossover with mutable parent clones (main
    thread)" and "(workers)": 6 offspring, each unscored, valid, a distinct
    object carrying a parent's content uuid. Red on base (0 vs 6).
  - "an abandoned batch is not filled": abandons after two crossovers (positive
    control asserts at least 2) and expects `[]`; goes red if the abandonment
    guard is removed.
- Added `test/NEAT/XorPlateauEscape_test.ts`: seeded (`seed: 1`,
  `trainPerGen: 0`, `threads: 1`) run from the one-synapse plateau must reach
  error below 0.24. Red on base (0.2499999925494889 after 300 generations),
  green after the fix (0.1993 at generation 11).
- Edited `test/breed/WorkerBreedingSubPhaseTiming.ts` "Worker-path breeding -
  failed worker responses do not contribute to sub-phases": the removed
  assertion `offspringCount === 0` ("Failed breedings should not count as
  offspring") is made untrue by this issue's change — the 10 failed pairs now
  return 10 mother clones. The test now asserts 10 returned offspring,
  `offspringCount` equal to that, and every crossover timing field
  (`geneticCompatibilityMs`, `alignmentCrossoverMs`, `sortNeuronsMs`,
  `batchConnectionMs`, `postBreedingRepairMs`) exactly 0, which keeps its stated
  intent that failed responses add no sub-phase timing.
- Edited comments only (no assertions) in `test/breed/ParallelBreeding.ts`
  "breedBatch produces valid offspring": they no longer say clones make
  `breedBatch` return fewer offspring.
- Unchanged tests that cover the timing contract and still pass:
  `test/breed/BreedingSubPhaseTiming.ts` (9 passed, with the gate-built
  `libneat_ai_backpropagation`), `test/breed/WorkerBreedingSubPhaseTiming.ts`.
- Targeted run on the head (after merging `origin/Develop`): `deno test -A` over
  `test/ci/PackageVersionNoDowngrade.ts`, the two new files,
  `test/breed/ParallelBreeding.ts`, `BreedingSubPhaseTiming.ts`,
  `WorkerBreedingSubPhaseTiming.ts`, `BreedingQuotaOvershoot_test.ts`,
  `BreedCaching.ts`, `test/NEAT/SeededEvolveDeterminism.ts` and
  `test/NEAT/EvolutionWorkCancellation.ts`: 45 passed, 1 failed (the
  `evolveDataSet` timing test, only because the bare run had no trainer
  library); that test passed (9 passed, 0 failed) with
  `NEAT_AI_BACKPROP_LIB_PATH` pointed at the library the gate built.
- A first `./quality.sh --skip-discovery` run (before the `offspringCount` fix
  and the merge) reached the test phase and reported the three sub-phase timing
  failures fixed above and
  `deno.json version must not be behind
  origin/Develop` (fixed by merging
  `origin/Develop`); it then hit the 25-minute timeout before the test phase
  finished.

<!-- vibe-quality-gate-skipped reason="the full ./quality.sh did not complete within this run's budget: a run with --skip-discovery timed out after 25 minutes in the test phase; the discovery step itself cannot run in this container (Discovery library file not found)" -->

Not checked: the full gate end to end, the discovery step, and whether the
original 1-in-18 stuck rate with background training (`trainPerGen` default) is
gone — that run is not seed-repeatable (#4261), so only the deterministic
`trainPerGen: 0` reproduction was verified.
