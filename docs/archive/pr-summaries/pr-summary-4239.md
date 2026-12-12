# PR Summary — Issue #4239

## Summary

The flaky checkpoint test was caused by a real product bug, not by test timing.
`Neat.populatePopulation` adopts the caller creature as population member 0.
Every `evolve*` teardown restored the champion into the caller
(`restoreEvolveChampion`, a `loadFrom`) **before** `writeCreatures`. So whenever
the caller was still a committed member and was not the champion, the checkpoint
saved the champion's genome in the caller's slot and lost the caller's committed
genome. In generation 1 two elitists are kept, so the case fires whenever the
caller ranks exactly second. That ranking varies from run to run, which is why
the test failed only now and then.

The new `persistEvolveOutcome` in `src/creature/EvolveTeardown.ts` owns the
order: it writes the checkpoint first, then restores the champion. `evolveDir`,
`evolveEnv` and `evolveRL` all call it. The test now ranks the caller strictly
second, so it covers the case on every run instead of by chance. Closes #4239.

## Spec

### Intent and Rationale

- The checkpoint must hold exactly the last committed genomes. Writing before
  the restore achieves that without cloning the caller or changing how
  `populatePopulation` adopts it.
- One helper replaces three identical inline `persist` bodies, so the order rule
  has a single owner.

### Essential Design Decisions

- When the write fails, the restore still runs, so the caller still ends up
  holding the champion, and the write error is rethrown. When both fail, an
  `AggregateError` carries both errors. No failure is swallowed.
- The restore now happens after an awaited write. The persist step still runs
  first in `runBoundedEvolveTeardown`, before worker termination and the replay
  drain, so the caller is restored before teardown returns, exactly as before.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@beeb4196baba — since
  2026-12-09T20:38:42Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**.
- The failure did not reproduce in this run's container without forcing the
  ranking: 6 isolated runs and 8 concurrent runs all passed. In those runs an
  instrumented copy showed the caller had been disposed in generation 1, so it
  was not in the committed population.
- On this host, `./quality.sh` needs a native `rust_scorer`. It was built from a
  sibling `stSoftwareAU/NEAT-AI-scorer` clone and passed with
  `--rust-scorer-bin`; nothing in this repository was changed for it.

## Evidence

This is a backend-only change, so no UI evidence applies.

```mermaid
sequenceDiagram
    participant T as runBoundedEvolveTeardown
    participant P as persistEvolveOutcome
    participant W as writeCreatures
    participant R as restoreEvolveChampion
    T->>P: persist
    P->>W: checkpoint neat.population (caller still holds its committed genome)
    P->>R: loadFrom(champion) into caller
    P-->>T: done (or write error rethrown after restore)
```

- **Before the fix:** the edited
  `test/NEAT/AbandonedCommitKeepsPreviousPopulation_test.ts` failed 8 of 8
  concurrent runs against the base production files
  (`git checkout Develop --
  src/creature/{CreatureTraining,EvolveTeardown,BoundedEvolveTeardown}.ts`).
  It failed with the exact line from the issue:
  `AssertionError: Values are not
  equal: the checkpoint must contain the last committed genomes`.
- **After the fix:** that test passed 64 of 64 runs under concurrent load (8
  batches of 8 at a time). An earlier version of the ranking wrapper, which only
  set the caller's score just below the best other member, failed the
  committed-caller control 1 of 48 times in the pre-PR verifier: when two other
  members tied for the top score, the caller ranked third and fell outside
  generation 1's two elitists. The wrapper now breaks ties explicitly.

## Test Plan

- `test/NEAT/AbandonedCommitKeepsPreviousPopulation_test.ts` (edited). It now
  wraps `neat.fitness.calculate` so the caller is ranked strictly second: it
  picks the first other member with the highest score as the top, sets the
  caller's score a clear gap below it, and lowers every other member scoring at
  or above the caller to below it. The caller is therefore a committed elite but
  not the champion on every run. It also asserts that the caller was in the
  committed population when generation 2 started, as a positive control. No
  assertion was removed or changed.
- `test/creature/PersistEvolveOutcome_test.ts` (new):
  - the checkpoint holds the caller's original genome and not the champion's,
    and the caller ends up holding the champion;
  - when the write fails with `Deno.errors.NotADirectory`, the error is still
    thrown and the caller holds the champion;
  - when the write and the restore both fail, the result is an `AggregateError`
    containing the `NotADirectory` error and the `ValidationError`;
  - with no `creatureStore`, the champion is restored and nothing reads the
    population.
- `./quality.sh --rust-scorer-bin=<built rust_scorer> < /dev/null` was run on
  the production fix commit and passed:
  `ok | 10930 passed (5 steps) | 0 failed | 55
  ignored`. The later
  tie-breaking change touches only the regression test; it was checked with
  `deno fmt`, `deno lint`, `deno check` and the concurrent runs above, and the
  worker re-runs the full gate.
- Docs updated to state the new order: `docs/TIMEOUTS.md` (the Persist first
  step), the `BoundedEvolveTeardown.ts` header and `persist` docs, the
  `EvolveTeardown.ts` header, and `CHANGELOG.md` (Fixed).

Not done or not checked: the failure was never seen without the forced ranking
in this container, so the issue's original two-run failure on the worker host
was not reproduced directly. The `evolveEnv` and `evolveRL` call sites have no
test of their own for this order; they share the helper and pass their existing
suites. Remaining risk: none known.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
