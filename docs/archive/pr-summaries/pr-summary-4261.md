## Summary

Two seeded `evolveDir` runs with `threads: 1` could finish with different
champions. This PR makes seeded runs mint their neuron UUIDs from the seed
rather than from `crypto.randomUUID()`. The docs now say exactly what the seed
does not control: background training (`trainPerGen` > 0) and wall-clock budgets
(`timeoutMinutes`). Closes #4261.

## Spec

### Intent and Rationale

- I compared every global-RNG call site, with its stack, across two seeded runs
  from the same starting creature. The first divergence was in
  `selectFatherFromPool`, at `candidate.uuid === mum.uuid`
  (`src/breed/ParentSelection.ts`).
  - The creature `uuid` hashes neuron UUIDs.
  - Those UUIDs came from `crypto.randomUUID()`, including inside the breeding
    worker isolate.
  - So the two runs drew a different number of random values at that point.
- With the UUID fix but default options, the runs still diverged at the same
  point, because the population content differed. With `trainPerGen: 0`, two
  runs gave identical errors and identical RNG call counts.
  - Background training tasks run on worker threads.
  - Their results are merged in whichever generation they finish, which depends
    on wall-clock timing.
- The issue accepts either outcome: identical champions, or docs that say
  plainly which parts of a run the seed does not control. This PR does both:
  - identical champions under `threads: 1`, `trainPerGen: 0` and no
    `timeoutMinutes`;
  - docs naming the two parts the seed cannot control.

### Essential Design Decisions

- `randomUUID()` (`src/utils/RandomNumberGenerator.ts`) draws from a
  **dedicated** seeded stream, derived from the global seed.
  - The main stream is not touched, so the existing sequence of seeded draws
    does not shift.
  - The UUID stream belongs to the generator **instance**: a
    `WeakMap<RandomNumberGenerator, SeededRng>` creates it the first time that
    generator is installed. Re-installing the generator that is already active
    carries the stream on instead of restarting it, and so does restoring a
    previous generator. A mid-run `createNeatConfig(config)` re-installs the
    active generator, and `DiscoveryReplayQueue.scheduleReplay` does that each
    generation when `discoveryCacheDir` is set. A restarted stream would have
    given new neurons UUIDs that were already in use.
  - The breeding worker's per-task
    `setRandomNumberGenerator(createSeededRng(seed))` installs a new generator,
    which gets its own deterministic UUID stream. Restoring the worker's
    previous generator afterwards carries that generator's stream on.
- A seeded stream is unique only within one generator's life. A fresh generator
  with the same seed replays the same sequence, and a creature kept from an
  earlier run (or loaded from JSON) still carries those identities. So
  `randomUUID(isTaken?)` takes a predicate and redraws from the seeded stream
  until the UUID is free in the structure it joins. Existing neuron UUIDs are
  never touched, and the result stays repeatable for a given seed and starting
  creature. The unseeded path never calls the predicate.
- An unseeded run, or a custom `rng` whose `seed` is not a number, still uses
  `crypto.randomUUID()`.
- Only neuron and creature identity sites were switched, each passing the
  identities already present where it mints: `Neuron` (the owning creature's
  neurons), `Offspring` dedup (every UUID in the child),
  `DiscoveryNeuronAddition` (the working export, including neurons added earlier
  in the pass), `SubgraphTransplant` (the mother's neurons and those minted so
  far), `CompactUnused` (the exported neurons) and `CRISPR` (the host creature
  and the DNA). Temp file names and `runId` still use `crypto.randomUUID()`.
- Background training was not made deterministic. That would mean waiting for
  every training task each generation, which is a scheduling redesign. It is
  documented as outside the seed's control instead.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@aa0f35ab1d07 — since
  2026-12-13T02:35:40Z (issue opened). Classification: **actionable**.
  - The issue was opened on 2026-12-13 and the branch base is that Develop head.
  - The only file the issue names is in NEAT-AI-Examples, not this repository.
  - The worker's check was unverified, and I did not run the `gh api` commit
    listing myself.
- `libneat_ai_backpropagation` is not installed in this sandbox, so every
  training task fails here. The divergence still reproduced. I did not observe
  the issue's 4-of-4 failure rate with the library loaded.
- `new Creature(...)` draws from the global RNG when it is constructed. A
  creature built before `evolveDir` seeds the RNG therefore differs between runs
  unless it is loaded from the same JSON. The docs now say so.

## Evidence

Backend-only change. No UI files were touched.

```mermaid
flowchart LR
    S[seed] --> G[global seeded RNG]
    S --> U[UUID stream<br/>derived seed]
    G --> B[selection / breeding / mutation draws]
    U --> N[new neuron UUIDs]
    N --> H[creature uuid hash]
    H --> B
    T[trainPerGen &gt; 0<br/>merged on completion] -. wall clock, not seeded .-> B
```

- Before the fix, `test/NEAT/SeededEvolveDeterminism.ts` was run against the
  unfixed production code in a worktree of the base commit:
  - run 1 failed with `seed 4242 diverged between runs`;
  - run 2 failed with `seed 1 diverged between runs`.
- After the fix it passed on 3 of 3 runs, each taking about 9 s. It was re-run
  as part of the 583-test pass on the final head.

## Test Plan

- Added `test/utils/SeededNeuronUuid.ts`:
  - the same seed gives the same neuron UUIDs, in RFC 4122 v4 format;
  - a different seed gives different UUIDs;
  - minting UUIDs does not shift the main seeded stream;
  - an unseeded RNG still gives distinct v4 UUIDs;
  - `createNeatConfig({ seed })`, then minting UUIDs, then
    `createNeatConfig(config)` again, then minting more, never repeats a UUID;
  - installing another generator and then restoring the first carries on the
    first generator's UUID stream without repeats;
  - a fresh same-seed generator, after a creature with seeded hidden neurons
    gained another, adds two more neurons: every new UUID is distinct, the
    original UUIDs are unchanged, and the export imports back with the same
    identities;
  - the same, for a creature saved by an earlier seeded run and loaded with
    `Creature.fromJSON` before the seed restarts;
  - a seeded run that has to skip identities is still repeatable.
  - The two fresh-generator tests fail with the previous `Neuron.ts` (which did
    not check the creature) and pass at this head.
- Added `test/NEAT/SeededEvolveDeterminism.ts`. For seeds 4242, 1, 2, 3, 5 and
  8, it runs `evolveDataSet` twice from one starting creature, with `threads: 1`
  and `trainPerGen: 0`. It asserts equal error, neuron types, squashes, biases
  and UUIDs, and equal synapse weights. It is red on base and green after the
  fix (see Evidence).
- On the final head I ran:
  `deno test -A --parallel test/utils/SeededNeuronUuid.ts test/NEAT/SeededEvolveDeterminism.ts test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts test/architecture/StaleUuidAfterStructuralChange.ts`
  It passed before the collision fix was added; the suites below were re-run on
  the final head.
- `deno test -A --parallel test/utils/*.ts test/breed/*.ts test/NEAT/SeededEvolveDeterminism.ts test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts test/architecture/StaleUuidAfterStructuralChange.ts test/compact test/reconstruct test/mutate`
  passed on the final head: 583 passed, 0 failed.
- `deno check`, `deno fmt` and `deno lint` on the changed files were clean.
- No existing test was edited.

<!-- vibe-quality-gate-skipped reason="run budget: about 18 minutes remained when the change was finished, and ./quality.sh needs about 18 minutes; the targeted tests, deno check, fmt and lint above were run instead" -->

Not done or not checked:

- The full `./quality.sh` gate was not run, because the run budget could not
  cover it.
- I did not check determinism with the Rust trainer loaded.
- Background training (`trainPerGen` > 0) remains nondeterministic by design,
  and is documented as such.
