## Summary

Bound supplied hidden/constant neuron IDs before they can advance the process
counter. Unsuitable IDs use UUID-derived handles. Numeric synapse references,
memetic data and checkpoint freeze lists follow the remap. Unsafe ID-only legacy
snapshots fail explicitly. Normalisation preserves numeric endpoint identity
where repair-time UUID labels are ambiguous. External imports retain UUID-first
endpoint resolution.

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
- Preserve valid ID-only legacy snapshots. Refuse unsuitable ID-only snapshots
  with `TopologyError` reason `INVALID_STATE`. Supplied UUIDs and tested 4.x
  semantic versions survive remapping.
- `deterministicIdFromUuid` now has one implementation in `NeuronId.ts`, used by
  neuron loading, normalisation and `Upgrade.CRISPR`. The hash formula is
  unchanged.
- Preserve numeric aliases through synapse resolution and bounded memetic
  ancestry conversion. Normalisation tracks repeated UUID labels (including
  input labels) so resolved numeric endpoints survive ambiguous repair graphs,
  with any required ID remap still applied. Unambiguous UUID labels retain
  precedence, including when malformed structural IDs overlap canonical
  input/output handles. External `loadFrom` remains UUID-first.
  `structuredClone` keeps non-finite endpoint values intact until remapping. A
  JSON clone would replace them with null. No persisted schema or cache key
  changes.
- Keep checkpoint freeze lists aligned with the in-place ID changes before
  either import path runs. Preserve role-specific keys and legacy pairs.
- Ignore non-array legacy weight groups during inspection and conversion,
  including in ancestry. Valid neighbouring weights still follow the remap.

### Undiscoverable Facts

The process counter can advance before a later invalid synapse weight causes
loading to fail. The admission check therefore applies even when callers leave
validation disabled. Checkpoint normalisation can also return early when all
numeric endpoints are present, so that shortcut checks admission too.

## Evidence

Issue #4413 reports that an ID at the runtime ceiling can exhaust the allocator.
Unsafe integers and non-finite values can also prevent successive allocations
from producing distinct valid IDs. The regression exercises both import paths
and validates insertion on an unrelated creature.

```mermaid
flowchart LR
    J[Supplied structural ID] --> A{Admitted?}
    A -- Yes --> K[Keep handle]
    A -- No --> U{UUID available?}
    U -- Yes --> H[Derive bounded handle]
    U -- No --> E[Typed refusal]
    H --> R[Remap numeric references]
    K --> C[Guarded counter update]
    R --> C
```

## Test Plan

Nine admission tests cover successful and rejected loads, legacy snapshots,
counter bounds, numeric aliases, checkpoint normalisation and UUID precedence.

- `test/creature/NeuronIdAdmission_test.ts::Creature.fromJSON and importCheckpoint isolate malformed structural IDs`
- `test/creature/NeuronIdAdmission_test.ts::rejected creature loads cannot poison later neuron allocation`
- `test/creature/NeuronIdAdmission_test.ts::structural ID admission preserves valid boundaries and rejects unsafe ID-only snapshots`
- `test/creature/NeuronIdAdmission_test.ts::ensureIdAbove ignores inadmissible IDs`
- `test/creature/NeuronIdAdmission_test.ts::ID remapping preserves numeric synapses and memetic ancestry on both import paths`
- `test/creature/NeuronIdAdmission_test.ts::checkpoint normalisation checks already-resolved numeric-only endpoints`
- `test/creature/NeuronIdAdmission_test.ts::external imports resolve UUID endpoints before conflicting numeric handles`
- `test/creature/NeuronIdAdmission_test.ts::checkpoint freezes follow structural IDs across both import shapes`
- `test/creature/NeuronIdAdmission_test.ts::legacy memetic maps tolerate non-array values in snapshots and ancestry`

Four repair tests check both weighted edges when a hidden neuron shares the
output label and memetic data forces full normalisation.

- `test/compact/NormaliseRepairIdentity_test.ts::normalise preserves both edges of an ambiguous-UUID repair graph with memetic data`
- `test/compact/NormaliseRepairIdentity_test.ts::normalised preserves both edges of an ambiguous-UUID repair graph with memetic data`
- `test/compact/NormaliseRepairIdentity_test.ts::adapter preserves both edges of an ambiguous-UUID repair graph with memetic data`
- `test/compact/NormaliseRepairIdentity_test.ts::mergeDuplicates preserves both edges of an ambiguous-UUID repair graph with memetic data`

### Existing test coverage

The base fixtures assumed that supplied ID `5001` would survive loading. That
value falls in the reserved input range. The following tests now identify
`hidden-1` by UUID and use its loaded handle where the API requires an integer.
The admission tests above cover rejection or remapping of out-of-range IDs.

Memetic updates must record the exact changed bias of 0.7 and preserve an
existing bias of 0.3 under the correct runtime key.

- `test/blackbox/MemeticUpdateDuplicateLoop.ts::memeticUpdate - detects bias changes between parent and child`
- `test/blackbox/MemeticUpdateDuplicateLoop.ts::memeticUpdate - preserves existing memetic data`

Squash analysis must still raise the specific TopologyError for each missing
record field.

- `test/discovery/EGSETypedErrors.ts::findCandidateSquash throws TopologyError when record value is undefined`
- `test/discovery/EGSETypedErrors.ts::findCandidateSquash throws TopologyError when record activation is undefined`

Cache candidates carry the wire UUID. Retrieval, filtering, limits and ordering
remain covered.

- `test/discovery/SupplementFromCache.ts::supplementFromCache returns candidates from cache`
- `test/discovery/SupplementFromCache.ts::supplementFromCache skips already-applied entries`
- `test/discovery/SupplementFromCache.ts::supplementFromCache skips entries referencing non-existent neurons`
- `test/discovery/SupplementFromCache.ts::supplementFromCache excludes duplicates of existing Phase 1 successes`
- `test/discovery/SupplementFromCache.ts::supplementFromCache respects maxSupplements limit`
- `test/discovery/SupplementFromCache.ts::supplementFromCache sorts by scoreDelta descending`

## Merge verification

- At `9a83d2b6`, checkpoint normalisation changed neuron IDs while
  `applyFreezeFlags` still read the original lists. The regression now verifies
  both import shapes, both synapse directions and reuse of the checkpoint.
- The same revision iterated legacy weight groups without checking their shape.
  The regression now loads null and object groups at the root and in ancestry,
  with and without a neighbouring weight that needs remapping.
- All 94 focused tests outside `test/transfer/Checkpoint.ts` passed, including
  both regressions, serialisation, repair, discovery, UUID and semantic version
  stability, and the merged OSV workflow tests.
- In `test/transfer/Checkpoint.ts`, 15 tests passed. Three training tests could
  not run because the container lacks `libneat_ai_backpropagation`.
- Deno formatting, lint, type checking and Markdown lint passed.
