## Summary

Genetic distance and father alignment run in NEAT-AI-core (#4477, #4478). This
deletes the TypeScript tests of that logic that a Rust test at the pinned
revision now asserts, and keeps the rest with a reason. No production code
changes. The full table is under **Decisions**.

Closes #4481

## Spec

### Intent and Rationale

- The second half of the ports: the rules have one owner, core, so they are
  tested once, there. TypeScript keeps tests of what it still does itself.

### Essential Design Decisions

- A test stays when core has no test of the same behaviour, even if its subject
  moved. That keeps `test/breed/Samples.ts`, the two tests in
  `test/breed/Father.ts` and the bias test.
- `createCompatibleFather` stays. No production code calls it, but the alignment
  replay does, and the issue keeps the replay.

### Undiscoverable Facts

- Intent revalidation: review — reviewed `Develop@9d3d60fa1a5e` and the
  milestone branch at `707e97c3d19b`, since 2026-12-28T05:35:24Z; 14 overlapping
  commits, 0 delivering this issue. The record was INCOMPLETE because the issue
  names test files without a directory. Those files' history under `test/breed`
  was then read through the API on both branches.
- Classification: **actionable**. The overlapping commits are the ports this
  issue follows (#4533, #4534), the crossover and parent ports, and discovery
  cache work. There is no `INTENT.md`.

## Evidence

Tests only, so there is nothing to see in a user interface.

- **Rust tests at the pin.** In a checkout of NEAT-AI-core at
  `f6ac8e954e66f5efd280c44905bca17dd665a518`,
  `cargo test --locked -p neat-core --test genetic_distance --test father_alignment`:
  5 passed and 9 passed, 0 failed.
- **Same cases.** The 11 distance and 32 alignment cases in core's
  `neat-core/tests/golden/` equal the ones in `test/fixtures/breed/`.
- **`scripts/parity-gate.sh`**, all four steps, with `NEAT_CORE_REV` set to the
  pinned revision: exit 0, 302 Deno tests passed, 0 failed. Without it, step 2
  follows the head of core's `Develop`. That moved during the run, and the
  download of its new bundle was refused with HTTP 403. This change needs no
  newer core, so the pin stays.
- **`./quality.sh`**: exit 0, 9,902 passed, 0 failed, 43 ignored. `rust_scorer`
  and `libneat_ai_backpropagation` were built for the run. The gate skipped its
  check of the optional discovery library, which is not installed here.

### Decisions

The Rust tests are in NEAT-AI-core under `neat-core/tests/`. "Distance case" is
a case of `genetic_distance.rs::gives_the_recorded_answers` and "alignment case"
one of `father_alignment.rs::gives_the_recorded_answers`. Both read core's copy
of this repository's corpus, whose cases are identical here and there.

#### Files with a deleted test

| TypeScript test                                                             | Decision                                                     | Rust test that replaces it, or the reason                                                                                                      |
| --------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **`test/breed/GeneticCompatibility.ts`**                                    | **file deleted**                                             |                                                                                                                                                |
| identical creatures; single hidden neuron match                             | moved                                                        | distance case `identical-parents`                                                                                                              |
| added neurons                                                               | moved                                                        | distance case `smaller-parent-is-contained`                                                                                                    |
| removed neurons; single hidden neuron mismatch                              | moved                                                        | distance case `no-shared-hidden-neuron`                                                                                                        |
| partial overlap; many hidden layers; compatibility falls as parents diverge | moved                                                        | distance cases `partial-overlap`, `partial-overlap-of-equal-sizes`, `identical-parents` and `no-shared-hidden-neuron`                          |
| same topology with other weights                                            | moved                                                        | distance case `same-neurons-different-values`                                                                                                  |
| same topology with other biases                                             | kept, now in `test/breed/GeneticCompatibilityBehavioural.ts` | every recorded case in core has a bias of 0                                                                                                    |
| both symmetry tests                                                         | moved                                                        | `gives_the_recorded_answers` asks for every case both ways round                                                                               |
| minimal creature; minimal against deep                                      | moved                                                        | distance cases `neither-has-a-hidden-neuron`, `mother-has-no-hidden-neuron`, `father-has-no-hidden-neuron`                                     |
| always from 0 to 1                                                          | moved                                                        | every distance case is compared exactly. The bridge also refuses any other number (`test/wasm/GeneticCompatibilityBridge.ts`)                  |
| **`test/breed/GeneticCompatibilityBehavioural.ts`**                         | **one test left, one added**                                 |                                                                                                                                                |
| no hidden neurons                                                           | moved                                                        | distance case `neither-has-a-hidden-neuron`                                                                                                    |
| identical hidden neurons                                                    | moved                                                        | distance case `identical-parents`                                                                                                              |
| completely different hidden neurons                                         | moved                                                        | distance case `no-shared-hidden-neuron`                                                                                                        |
| partial overlap; one match out of the larger set                            | moved                                                        | distance case `partial-overlap`                                                                                                                |
| symmetric; between 0 and 1                                                  | moved                                                        | `gives_the_recorded_answers`, as above                                                                                                         |
| smaller set for the ratio                                                   | moved                                                        | distance case `smaller-parent-is-contained`                                                                                                    |
| same wire UUIDs, other runtime ids                                          | kept                                                         | TypeScript chooses what core is sent: UUIDs, not runtime ids                                                                                   |
| **`test/breed/HiddenNeuronUUIDCache.ts`**                                   | **one test deleted**                                         |                                                                                                                                                |
| `geneticCompatibility` uses the cached UUIDs                                | moved                                                        | distance case `identical-parents`. It filled the cache of runtime ids, which distance does not read                                            |
| the other five                                                              | kept                                                         | `Creature.getHiddenNeuronIds` is TypeScript                                                                                                    |
| **`test/breed/DiversityBreeding.ts`**                                       | **one test deleted**                                         |                                                                                                                                                |
| Europa creatures are genetically distant                                    | moved                                                        | distance cases `no-shared-hidden-neuron` and `identical-parents`                                                                               |
| the others                                                                  | kept                                                         | they test father selection, not distance (#4483)                                                                                               |
| **`test/breed/InputWeightCrossover.ts`**                                    | **one test deleted**                                         |                                                                                                                                                |
| incompatible parents have zero compatibility                                | moved                                                        | distance case `no-shared-hidden-neuron`                                                                                                        |
| the others                                                                  | kept                                                         | they test crossover (#4482)                                                                                                                    |
| **`test/architecture/IntegerNeuronIds.ts`**                                 | **one test deleted**                                         |                                                                                                                                                |
| identical structures score 1                                                | moved                                                        | distance case `identical-parents`                                                                                                              |
| the others                                                                  | kept                                                         | runtime ids exist only in TypeScript                                                                                                           |
| **`test/breed/Father.ts`**                                                  | **one test left, one added**                                 |                                                                                                                                                |
| `CompatibleFather`                                                          | moved                                                        | alignment cases `same-connections-through-a-shared-neuron` and `aligned-father-keeps-everything-else`                                          |
| neuron UUID used elsewhere; multiple matching neurons                       | moved                                                        | alignment case `same-connections`: one neuron matches, and one with a connection more does not                                                 |
| alignment does not depend on the index; parent-only UUIDs                   | moved                                                        | alignment cases `a-shared-neuron-is-an-anchor` (the shared neuron is at another index) and `real-uuid-stays-put` (the father's own name stays) |
| no matching neurons                                                         | moved                                                        | alignment case `same-connections-are-by-the-old-names`                                                                                         |
| shuffled synapses                                                           | kept                                                         | TypeScript numbers the synapses, and core has no test that reverses them                                                                       |
| **`test/breed/SharedAnchorSyntheticUuid.ts`**                               | **file deleted**                                             |                                                                                                                                                |
| many shared UUIDs; a single shared anchor; the same from loaded creatures   | moved                                                        | alignment case `a-shared-neuron-is-an-anchor`                                                                                                  |
| no shared UUIDs                                                             | moved                                                        | alignment case `location-from-the-input`                                                                                                       |
| alignment does not depend on the array position                             | kept, now in `test/breed/Father.ts`                          | TypeScript numbers the neurons, and core has no test that lists one father in two orders                                                       |
| **`test/breed/SyntheticLocationFatherAlignment.ts`**                        | **file deleted**                                             |                                                                                                                                                |
| above the threshold                                                         | moved                                                        | alignment cases `real-uuid-overlap-above-the-threshold` and `father-has-only-the-mothers-neurons`                                              |
| below the threshold, from exports and from loaded creatures                 | moved                                                        | alignment cases `location-from-the-input` and `real-uuid-overlap-below-the-threshold`                                                          |
| threshold of 0, from exports and from loaded creatures                      | moved                                                        | alignment case `threshold-of-zero-turns-location-off`                                                                                          |
| the input anchor alone matches                                              | moved                                                        | alignment case `location-from-the-input`                                                                                                       |
| a stable UUID is not claimed twice                                          | moved                                                        | alignment cases `real-uuid-stays-put` and `same-connections-through-a-shared-neuron`                                                           |

The deleted tests from loaded creatures, and those that looked for a location
name in the result, also stay covered here: `test/breed/RustAlignmentParity.ts`
replays every alignment case from loaded creatures too, and checks that each
name belongs to a parent.

#### Files kept whole

| TypeScript test                                                                                            | Reason                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `test/breed/RustDistanceParity.ts`, `test/breed/RustAlignmentParity.ts` (with `test/breed/BreedCorpus.ts`) | the corpus replays, which the issue keeps                                                                                  |
| `test/wasm/GeneticCompatibilityBridge.ts`, `test/wasm/FatherAlignmentBridge.ts`                            | the bridge tests, which the issue keeps                                                                                    |
| `test/creature/NeuronUuidStability.ts`                                                                     | the issue keeps it                                                                                                         |
| `test/breed/FatherDegenerateInputs.ts`                                                                     | `parentFromCreature` numbers a creature that lists fewer inputs than it has, in TypeScript                                 |
| `test/breed/FatherLiveness.ts`                                                                             | when a batch lets go of its fathers is TypeScript scheduling                                                               |
| `test/breed/FatherPerformance.ts`                                                                          | the two ways to ask, from an export and from a loaded creature, are both TypeScript, and so is building the father         |
| `test/breed/Samples.ts`                                                                                    | sample 2 gives a neuron that both parents hold another name because of its connections. No recorded case in core does that |
| `test/breed/SyntheticLocationE2E.ts`                                                                       | goes through `Offspring.breed`, `creatureValidate` and `exportJSON`, which are TypeScript                                  |
| `test/breed/ParentSelection.ts`, "compatible father - unfrozen export …"                                   | the father's export is built in TypeScript. The file's other tests are for #4483                                           |
| `test/breed/InterSpeciesBreeding.ts`, "GRQ-25-1 and Europa have near-zero …"                               | checks that two sample files share no neuron, which the rest of the file relies on                                         |

Files that only call `geneticCompatibility` on the way to testing something else
are not listed: they are about crossover (#4482) or the choice of parents
(#4483).

#### Already gone

| TypeScript test                       | Decision         | Reason                                                                                                                |
| ------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| `test/breed/DistanceCache.ts`         | dropped in #4533 | the cache it tested was deleted, because it no longer helped on a large creature                                      |
| `test/breed/SyntheticLocationUuid.ts` | dropped in #4534 | its functions were deleted. Their rules are in the `location-…` and `neighbours-of-a-shared-neuron-…` alignment cases |

#### Thin entry points

None to delete: each function that #4477 and #4478 left in TypeScript still has
a caller that stays.

| Function                                                      | Callers left                                                                                                                                                                                                                |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `geneticCompatibility`, `createCompatibleFatherFromCreatures` | father selection in `src/breed/ParentSelection.ts`                                                                                                                                                                          |
| `createCompatibleFather`                                      | no production code. The alignment replay, `test/breed/Father.ts`, `test/breed/FatherPerformance.ts`, `test/breed/Samples.ts` and two benchmarks call it, and `test/deadcode/RedundantExports.ts` checks that it is exported |

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The PR table covers every such test file, and no row is "dropped" or
  "kept" without a reason — evidence: the tables under **Decisions** in
  `docs/archive/pr-summaries/pr-summary-4481.md` — reviewer: met
- **met** — Every deleted test names a Rust test present at the pinned
  `neatCore.rev` — evidence: `gives_the_recorded_answers` in core's
  `neat-core/tests/genetic_distance.rs` and
  `neat-core/tests/father_alignment.rs`, run at that revision — reviewer: met
- **met** — No thin entry point remains that only a deleted test called —
  evidence: `src/breed/ParentSelection.ts` and
  `test/breed/RustAlignmentParity.ts` call the ones that remain — reviewer: met
- **met** — The corpus replay tests and `scripts/parity-gate.sh` still pass, and
  `./quality.sh` passes — evidence: `test/breed/RustDistanceParity.ts`,
  `test/breed/RustAlignmentParity.ts` and both gate runs under **Evidence** —
  reviewer: met
- **unrequested** — the two order tests in `test/breed/Father.ts` now name the
  UUIDs they expect — reviewer: unrequested — reason: they passed when no neuron
  was renamed, and the tests beside them that would have caught that are deleted
  here

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — a test must be able to fail on the wrong result: the array
  position test sorted the names, so two swapped names would pass — evidence:
  `test/breed/Father.ts:151` — reason: fixed in this diff. A second review of
  the final diff found no violation
- **clean** — this repository has no `CODING-STANDARDS.md`, so the reviewer read
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md`, `CONTRIBUTING.md` and
  `docs/DOC_STYLE.md`. No rule there is marked as by review only. It checked for
  timing calls, environment changes and source grepping in tests, test file
  names, Australian English, NEAT against NEAT-AI, TypeScript fallbacks,
  UUID-only identity, comments against the code, the three version fields, and
  references to deleted files

## Test Plan

No behaviour is retired: each deleted test's behaviour is asserted by the Rust
test in its row under **Decisions**.

- `test/breed/Father.ts`: "Consistent key generation with shuffled synapses" now
  also names the UUIDs it expects, because it passed when neither father was
  renamed. "cross-machine round-trip — alignment is independent of neuron array
  position" came from `test/breed/SharedAnchorSyntheticUuid.ts`. It compared two
  sorted results and now names which neuron takes which UUID in each order.
- `test/breed/GeneticCompatibilityBehavioural.ts`: "same topology with different
  biases yields 1.0" came from `test/breed/GeneticCompatibility.ts` with the
  same expected value.
- `test/breed/HiddenNeuronUUIDCache.ts`, `test/breed/DiversityBreeding.ts`,
  `test/breed/InputWeightCrossover.ts` and
  `test/architecture/IntegerNeuronIds.ts` each lose one test, and their other
  tests are unchanged.
- These tests pin behaviour that already works, so they pass on the base branch
  too.

**Not done:** `Creature.getHiddenNeuronIds` has no production caller either, but
it predates the ports, is public, and has tests that stay, so it is left alone.
