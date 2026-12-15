## Summary

`frozen` stopped only bias and weight mutation. Structural mutation could still
add or remove synapses around a frozen neuron, remove it, or change its squash.
Crossover also dropped every `frozen` flag, because `Offspring.breed` built the
child's neurons and synapses without copying it. This PR keeps frozen parts in
place through every mutation operator and through crossover. It also adds
`refitFrozenCandidates`, which deliberately replaces one frozen value with one
candidate per caller-supplied value. Closes #4260.

## Spec

### Intent and Rationale

- One guard in `AbstractMutationOperator.mutate()` covers all 13 operators in
  `src/mutate/`. Patching each operator's selection by hand would have covered
  only the ones someone remembered. `AddConnection` overrides `mutate()`, so it
  runs its own body through the same `guardFrozenStructure`.
- `AddConnection` also never picks a frozen neuron as a target: the
  rejection-sampling draw and the full-scan list (with or without a focus list)
  both skip it. Without that, a draw that landed on a frozen neuron was rolled
  back and reported no change, even when a legal target was open, so
  `randomConnectMissing` left inputs unconnected. The guard stays as the
  backstop. With nothing frozen, the draws are the same as before.
- The guard snapshots the creature, runs the operator, then checks the result
  with `findFrozenStructureViolation`. On a violation it restores the snapshot
  and reports no change. A creature with nothing frozen skips the snapshot
  entirely.
- Crossover fixes the cause rather than relying on the check alone:
  - the child copies `frozen` onto its neurons and synapses;
  - a parent's frozen version of a neuron wins;
  - crossover does not force a frozen neuron into the child. The final check
    drops (returns `undefined`, no throw, no diagnostics) any child that lost
    one of the mother's frozen parts or broke one it took from the father.
    Forcing the neuron in would strand it with no outward synapse when the
    chosen consumer no longer reads it, and `creatureValidate` would then throw.
    A frozen synapse into a neuron that is not frozen is carried only by that
    final check; the neuron-level preference does not reach it.

### Essential Design Decisions

- What "in place" means (`src/architecture/FrozenStructure.ts`):
  - A frozen neuron keeps its frozen flag, `type`, `bias`, `squash` and its
    **set** of inward synapses `(source, role)`. Weights of its non-frozen
    inward synapses may still change, because that is weight mutation, not a
    structural edit. Its outward synapses are not part of it.
  - A frozen synapse keeps existing, still frozen, with its weight.
  - Identity is the wire label (`input-N`, `output-N`, uuid), never the runtime
    integer id.
  - Consequence: a new synapse cannot land on a frozen neuron but can land on a
    non-frozen output, as the issue asks.
- Crossover checks the child against both parents:
  - every one of the mother's frozen parts must be in the child;
  - a father's frozen part must be intact only where the child took it.
  - A child that fails is dropped (`undefined`), the same outcome as an existing
    failed breed.
  - With nothing frozen, crossover draws the same random numbers as before.
- `refitFrozenCandidates(creature, target, values)`
  (`src/transfer/FrozenRefit.ts`):
  - It returns one entry per value, in order. Each accepted entry is a new
    creature with only that one bias or weight replaced and the frozen flag
    kept.
  - A non-finite value, or one whose magnitude exceeds `MAX_SAFE_WEIGHT_BIAS`
    (which loading would otherwise clamp to a different value), becomes
    `accepted: false` with a reason and does not affect the others. Every
    accepted entry holds exactly its reported value.
  - A missing, non-frozen or ambiguous target throws `ValidationError`, which
    refuses the whole call.
  - It never scores and never modifies the input creature.
- `Mutator.revertCreature` and the new guard share one restore,
  `restoreCreatureFromSnapshot` (`src/architecture/RestoreCreatureSnapshot.ts`).
  That restore now also calls `clearCache()`, so topology caches built during
  the undone edit are not left stale.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@f782cdfc089d — since
  2026-12-12T23:22:23Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**.
- The issue states no acceptance-criteria list, so no Spec or Standards reviewer
  was dispatched.
- This sandbox has neither the native `rust_scorer` nor
  `libneat_ai_backpropagation`.
  - `./quality.sh` stops at its `rust_scorer` preflight.
  - Every `evolveDir` test, including `test/NEAT/OverrunEnforcement.test.ts`,
    fails here with `RustTrainDirError` because the library is missing.

## Evidence

Backend-only change. No UI files were touched.

```mermaid
flowchart LR
    M[operator.mutate] --> C{anything frozen?}
    C -- no --> P[performMutation, as before]
    C -- yes --> S[shallowClone snapshot] --> P2[performMutation]
    P2 --> V{findFrozenStructureViolation}
    V -- intact --> R[result]
    V -- violated --> U[restoreCreatureFromSnapshot] --> F[return false]
```

Before the fix, I watched the new tests fail on the unchanged code. Examples:

- AddConnection added `h1` as an inward synapse of frozen `h2`, and added
  `input-0` into frozen `output-0`.
- SubConnection dropped `input-2 -> h3` from frozen `h3`.
- SubNeuron removed frozen `h2`.
- The ModSquash and AddNeuron tests also failed.
- A crossover child carried frozen `h1` with no frozen flag, and another took
  the father's bias of 0.9 instead of the mother's frozen 0.1.
- `randomConnectMissing` on a 3-input creature with frozen hidden neurons and
  `input-2` unconnected left `input-2` unconnected in 136 of 200 runs before the
  `AddConnection` target filter, and in 0 of 200 after it.
- The two `FrozenConnectMissing` tests fail with the `AddConnection` filter
  reverted.
- The stranded-frozen-neuron crossover test fails with a `TopologyError`
  ("hidden neuron h2 has no outward connections") when a loop that carries every
  frozen neuron into the child is added to `Offspring.breed`; that loop was
  removed.
- The two new frozen-synapse crossover tests fail with the final crossover check
  in `Offspring.breed` disabled: `frozen synapse input-0|h4|none lost` for the
  mother case, and a weight mismatch on `input-0|h4|none` for the father case.

## Test Plan

- `test/mutate/FrozenStructuralMutation.ts` (new, 9 tests):
  - Covers AddConnection, SubConnection, SubNeuron, ModSquash and AddNeuron,
    each run 150 times on partly frozen and fully frozen hidden layers.
  - The expected frozen fingerprint is built from `exportJSON()` in the test,
    not from the production checker.
  - Each test has a positive control showing the operator still changes the
    parts that are not frozen.
  - It also covers a new synapse landing on a non-frozen output and never on a
    frozen output.
- `test/breed/FrozenCrossover.ts` (new, 7 tests):
  - every child keeps the mother's frozen parts, with the flag set;
  - no child takes the father's value at a neuron the mother froze;
  - a father's frozen neuron wins over the mother's unfrozen version;
  - children still mix the non-frozen structure (positive control);
  - every child keeps the mother's frozen synapses into non-frozen neurons
    (`input-0 -> h4`, `h4 -> output-1`), with weight and flag, when the father
    has other weights or lacks them;
  - mirrored: wherever a child carries the father's frozen synapses into
    non-frozen neurons, they keep his weight and flag, when the mother carries
    them unfrozen with other weights. Both have positive controls that children
    are returned and, for the father case, that the synapses are carried.
  - a mother whose frozen `h2` feeds only the non-frozen `h3`, with a father
    that lacks `h2` and feeds `h3` from the input: every attempt returns a child
    that keeps `h2` in place or returns `undefined`, never throws, and leaves
    both parents unchanged. Positive controls: some children are returned and
    some are dropped.
- `test/reconstruct/FrozenConnectMissing.ts` (new, 2 tests):
  - `randomConnectMissing` on a creature with frozen hidden neurons and two
    unconnected inputs connects each of them to a non-frozen neuron, with the
    frozen parts unchanged;
  - `AddConnection.mutate()` returns `true` on every run while a non-frozen
    target is open.
- `test/transfer/FrozenRefit.ts` (new, 7 tests):
  - bias and weight targets give one candidate per value, with only that value
    changed;
  - a NaN or Infinity in the middle of the list is rejected while its neighbours
    still produce candidates;
  - for both bias and weight, a value of 1e20 or -1e20 between valid values is
    rejected with a reason, the neighbours are accepted, and
    `±MAX_SAFE_WEIGHT_BIAS` itself is accepted holding exactly that value;
  - missing, non-frozen and ambiguous targets each throw, and the same target
    made legal is accepted as a control.
- Passing a directory to `deno test` only collects `*_test.ts`-style names, so
  the earlier directory-based command did not run the `Frozen*.ts` files. They
  were run by name instead. On the head, every `.ts` file in `test/mutate`,
  `test/breed`, `test/transfer` and `test/reconstruct`, plus
  `test/NEAT/Mutator*.ts`, `test/NEAT/RankShapedAcceptance.ts`,
  `test/creature/NeuronUuidStability.ts`,
  `test/creature/SemanticVersionStability.ts`, `test/creature/ShallowClone.ts`,
  `test/docs/ModExportBanners.ts`, `test/docs/ApiReferenceSourceFacts.ts` and
  `test/architecture/PublicAPI.ts` (136 files): 869 passed, 2 failed.
  - Both failures are `RustTrainDirError` because `libneat_ai_backpropagation`
    is missing here: `test/transfer/Checkpoint.ts` (transfer learning fine-tune)
    and `test/breed/BreedingSubPhaseTiming.ts` (via `evolveDataSet`). They fail
    the same way with this pass's changes removed.
- `./quality.sh --lint-only` and `./quality.sh --check-only` on the head both
  passed (exit 0).
- No existing test was edited; `test/breed/FrozenCrossover.ts` is new in this PR
  and was extended.

<!-- vibe-quality-gate-skipped reason="./quality.sh stops at its preflight: the native rust_scorer is not installed in this sandbox (environmental). The lint-only and check-only stages and the targeted suites above were run instead" -->

Not done or not checked:

- The full `./quality.sh` test stage did not run (no `rust_scorer` here), and no
  `evolveDir` test ran (no `libneat_ai_backpropagation`).
- The batch-level `fix()` that `Mutator` runs after a mutation batch is not
  guarded. The issue names the operators and crossover, and each of those now
  leaves frozen parts in place before `fix()` runs.
- Compaction, discovery and CRISPR edits were not changed. The issue does not
  name them, and compaction already passes frozen synapses to core.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
