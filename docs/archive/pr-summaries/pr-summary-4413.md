## Summary

Bound supplied hidden/constant neuron IDs before they can advance the process
counter. Unsuitable IDs use UUID-derived handles; numeric synapse and memetic
references follow the remap. Unsafe ID-only legacy snapshots fail explicitly.
Normalisation preserves numeric endpoint identity where repair-time UUID labels
are ambiguous; external imports retain UUID-first endpoint resolution.

Closes #4413.

## Spec

### Intent and Rationale

- Creature and checkpoint imports must leave allocation usable for unrelated
  creatures, including when loading later fails for another reason.
- `isAdmissibleStructuralNeuronId` in `src/architecture/NeuronId.ts` owns
  admission. Neuron loading, normalisation (including its early return) and
  `ensureIdAbove` use it.

### Essential Design Decisions

- Admit numeric safe integers in `[1_000_000, 2_000_000_000)`. This matches the
  existing UUID-derived range and reserves over 147 million IDs below the
  runtime ceiling. Canonical input/output IDs keep their separate scheme.
- Preserve valid ID-only legacy snapshots; refuse unsuitable ID-only snapshots
  with `TopologyError` reason `INVALID_STATE`, rather than inventing lineage.
  Supplied UUIDs and tested 4.x semantic versions survive remapping.
- `deterministicIdFromUuid` now has one implementation in `NeuronId.ts`, used by
  neuron loading, normalisation and `Upgrade.CRISPR`. The hash formula is
  unchanged.
- Preserve numeric aliases through synapse resolution and bounded memetic
  ancestry conversion. Normalisation tracks repeated UUID labels (including
  input labels) so resolved numeric endpoints survive ambiguous repair graphs,
  with any required ID remap still applied. Unambiguous UUID labels retain
  precedence, including when malformed structural IDs overlap canonical
  input/output handles. External `loadFrom` remains UUID-first.
  `structuredClone` keeps non-finite endpoint values intact until remapping; a
  JSON clone would replace them with null. No persisted schema or cache key
  changes.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@dd247d468f65 — since
  2026-12-25T15:19:09Z (issue opened) — NOT verified: `Creature.fromJSON` is
  named without a directory and is not a file at the root of Develop, so it was
  not checked; `EvolveTeardown.ts` is named without a directory and is not a
  file at the root of Develop, so it was not checked; `JSON.parse` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked; `Number.isInteger` is named without a directory and is not a file at
  the root of Develop, so it was not checked; `config.creatures` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked; `json.id` is named without a directory and is not a file at the root
  of Develop, so it was not checked.
- Classification: **actionable**. Manual REST commit queries against Develop
  since the recorded opening time returned empty arrays for the named source
  files, resolved `src/Creature.ts`, `src/creature/EvolveTeardown.ts`,
  `src/config/NeatConfig.ts`, checkpoint/upgrade files and `INTENT.md`. No
  tracked `INTENT.md` exists here. The worker's unverified check was not used as
  clearance.
- Graft tools were absent. Local reads supplied the inspection evidence.
- Native scorer/trainer artifacts were absent; the limitations below are
  observed failures, not successful quality checks.

## Evidence

- #4413: 🟡 Unchecked neuron id in creature JSON poisons the process-wide id
  counter (src/neuron/NeuronSerialization.ts:161), confirmed through the GitHub
  REST API.
- Regression identifier:
  `test/creature/NeuronIdAdmission_test.ts::Creature.fromJSON and importCheckpoint isolate malformed structural IDs`.
  Before the production fix, this failed because subsequent allocated IDs
  exceeded the valid range. All four initial regression tests failed on
  unchanged production code; the six final tests pass.
- The original trigger is closed with no trivial equivalent bypass through the
  changed admission paths: `MAX_NEURON_ID`, unsafe integers, non-finite values,
  fractions and wrong runtime types cannot advance the counter through
  `ensureIdAbove`. Structural imports either admit a bounded handle, derive one
  from the UUID, or refuse unsafe ID-only input. The default
  unchecked-validation load, checkpoint normalisation shortcut and later load
  failure are covered.
- Backend-only change; behavioural tests replace visual evidence.

```mermaid
flowchart LR
    J[Creature or checkpoint JSON] --> A{Structural ID admitted?}
    A -- Yes --> K[Keep handle]
    A -- No --> U{UUID available?}
    U -- Yes --> H[Derive bounded handle]
    U -- No, supplied ID --> E[Typed refusal]
    H --> R[Remap synapses and memetic references]
    K --> C[Guarded counter update]
    R --> C
```

## Test Plan

Added `test/creature/NeuronIdAdmission_test.ts` with these actual test
identifiers:

- `test/creature/NeuronIdAdmission_test.ts::Creature.fromJSON and importCheckpoint isolate malformed structural IDs`
  — hidden/constant neurons, malformed values, UUID/version preservation,
  distinct valid later allocations and unrelated neuron insertion/validation.
- `test/creature/NeuronIdAdmission_test.ts::rejected creature loads cannot poison later neuron allocation`
  — both imports reach `INVALID_SYNAPSE_WEIGHT` after reading the structural ID.
- `test/creature/NeuronIdAdmission_test.ts::structural ID admission preserves valid boundaries and rejects unsafe ID-only snapshots`
  — both admitted endpoints, valid legacy controls and unsafe ID-only refusal.
- `test/creature/NeuronIdAdmission_test.ts::ensureIdAbove ignores inadmissible IDs`
  — direct counter guard.
- `test/creature/NeuronIdAdmission_test.ts::ID remapping preserves numeric synapses and memetic ancestry on both import paths`
  — integer, string, Infinity and NaN aliases, including ancestry-only remaps.
- `test/creature/NeuronIdAdmission_test.ts::checkpoint normalisation checks already-resolved numeric-only endpoints`
  — the early-return bypass with populated numeric endpoints and no memetic
  data.

Observed final results:

- Targeted `deno fmt --check`, `deno lint`, and
  `deno check mod.ts test/creature/NeuronIdAdmission_test.ts`: passed.
- `deno test -A` over the following files: **125 passed, 0 failed**:
  `test/creature/NeuronIdAdmission_test.ts`,
  `test/neuron/NeuronSerialization.ts`,
  `test/creature/CreatureSerialization.ts`,
  `test/creature/CreatureSerializationPolicy.ts`,
  `test/architecture/IntegerNeuronIds.ts`,
  `test/architecture/NormaliseCreatureExportForwardOnly.ts`,
  `test/transfer/CheckpointImportShapeValidation.ts`,
  `test/creature/NeuronUuidStability.ts`,
  `test/creature/SemanticVersionStability.ts`,
  `test/creature/LoadPrunesDanglingMemetic.ts`,
  `test/creature/MemeticAncestryDepth.ts`,
  `test/reconstruct/UpgradeCorrectNoOp.ts`.
- `deno test -A --filter importCheckpoint test/transfer/Checkpoint.ts`: **7
  passed**, 11 filtered out.
- `deno test -A test/reconstruct/LegacyFormat.ts test/CRISPR/UuidAliases.ts`:
  **9 passed**. These protect the legacy upgrade and alias paths after hash
  consolidation. No existing test assertions were removed or changed.
- An earlier unfiltered targeted run: **130 passed, 3 failed**. The three
  `test/transfer/Checkpoint.ts` training tests (frozen synapses, frozen biases,
  task-A/task-B fine-tuning) failed with
  `RustTrainDirError: trainDir requires
  libneat_ai_backpropagation, which was not found or failed to load`.
- `timeout 240 ./quality.sh < /dev/null`: **failed at prerequisite validation**:
  `Native rust_scorer is required (quality.sh default) but was not found.` The
  full gate's later stages did not run. No fallback or weakened checks added.

## Merge verification

Full quality and native-training checks remain unverified until their native
artifacts are provisioned. Resume with `./quality.sh < /dev/null` after
installing `rust_scorer` and setting `NEAT_AI_BACKPROP_LIB_PATH` to the trainer
library. CI remains pending. No PR was created or branch pushed in this executor
pass.

Skipped/not checked: full-suite execution after the gate's prerequisite failure,
production evolution, and CI. Remaining risk: native integration is unverified.

## Security-fix gate retry

Renamed the regression file to `test/creature/NeuronIdAdmission_test.ts` so the
worker recognises its Deno tests. Test bodies and production code are unchanged.
All six identifiers above now cite the recognised filename.

Local discrimination verification used an isolated worktree at base
`cc6a7f716abcd29c0d086f3da10d41af2b903527` (the current `origin/Develop` and
merge base), with only the renamed head test file copied into it. For each of
the six named tests, ran
`deno test -A --filter '<test name>' test/creature/NeuronIdAdmission_test.ts` on
base and head in separate processes: **all six failed on base and passed at
head**. Base failures were allocator assertions, missing unsafe-ID refusal, or
invalid-ID validation errors; no runner or build failures occurred. Running the
whole file also produced **0 passed, 6 failed on base** and **6 passed, 0 failed
at head**.

The retry's `./quality.sh < /dev/null` still stops at prerequisite validation:
`Native rust_scorer is required (quality.sh default) but was not found.` Full
quality remains unverified; no production change or gate bypass was added.

## Pre-PR verifier retry — required item 1

Fixed the ambiguous-UUID repair regression and all three reported caller
regressions. Four new behavioural tests in
`test/compact/NormaliseRepairIdentity_test.ts` each failed on the pre-fix head:
the input-to-hidden edge became input-to-output, and the hidden-to-output edge
became an output self-loop. All four pass after the fix:

- `normalise preserves both edges of an ambiguous-UUID repair graph with memetic data`
  covers `normaliseCreatureExport`.
- `normalised preserves both edges of an ambiguous-UUID repair graph with memetic data`
  covers the exported wrapper.
- `adapter preserves both edges of an ambiguous-UUID repair graph with memetic data`
  covers `runCoreGraphOperation` and its request-local UUID aliases.
- `mergeDuplicates preserves both edges of an ambiguous-UUID repair graph with memetic data`
  covers the duplicate-synapse repair entry point and asserts zero merges.

Each test uses a hidden neuron and output neuron both labelled `output-0`,
includes memetic data to bypass the resolved-ID shortcut, and asserts that both
original weighted edges survive. Cases cover already-admissible IDs and IDs
requiring remapping (hidden `Infinity`, non-canonical output ID); direct
normalisation and pruning also assert remapped memetic bias/weight references.

`test/creature/NeuronIdAdmission_test.ts::external imports resolve UUID endpoints before conflicting numeric handles`
additionally verifies UUID-first endpoint resolution in both `Creature.fromJSON`
and `importCheckpoint`, with memetic data present. The original six admission
regressions remain unchanged and pass.

Validation for this retry:

- Focused tests: **145 passed, 0 failed** across the earlier admission,
  serialisation, normalisation, invariant and upgrade suites, plus
  `test/compact/NormaliseRepairIdentity_test.ts`,
  `test/compact/RuntimeIdentityTransport.ts`,
  `test/compact/MergeDuplicateSynapses.ts`, and
  `test/compact/MergeDuplicateSynapsesTagDedup.ts`. The ancestry suite's current
  filename is `test/creature/MemeticAncestryDepth_test.ts`.
- Checkpoint import tests: **7 passed**, 11 filtered out.
- Targeted formatting and lint checks: passed; the focused test run also
  type-checked the test files and their imports.
- `./quality.sh < /dev/null` still stops at prerequisite validation because
  native `rust_scorer` is absent. Full quality remains unverified locally; no
  check was weakened or bypassed.
