## Summary

Checkpoint version 2 persists freeze selections by wire UUID, retaining runtime
IDs in the export options. Imports reject malformed, unmatched or unrecoverable
freeze targets instead of losing protections. Input/output remapping carries the
UUID endpoints and freeze selections together. Remapped outputs are ordered by
canonical target position before loading, so learned content and protections
arrive at the same destination.

**Behaviour change.** For UUID checkpoints, `importCheckpoint` previously
ignored explicit `inputIdMapping` and `outputIdMapping` wherever the source UUID
still resolved in the target (for example, a same-size swap). These mappings now
take effect with or without freeze lists and can change the network's results.

Closes #4438.

## Spec

### Intent and Rationale

- Runtime handles can change after serialisation; stable UUID selections
  preserve the caller's requested protections across both import paths.
- `convertFreezeTargets` owns endpoint conversion and pair/triple semantics;
  `validateFreezeTargets` checks selections against actual topology.

### Essential Design Decisions

- Version `2.0.0` stores `frozenNeuronUuids` and UUID `frozenSynapseKeys`.
  `frozenNeuronIds` remains the caller-facing runtime export option.
- Version `1.0.0` accepts unique UUID endpoints in synapse keys, including
  canonical inputs and outputs. Numeric targets need unambiguous original
  aliases. Missing structural aliases require re-export from the live source.
  Conversion upgrades the checkpoint in place before normalisation so repeated
  imports remain safe.
- Pairs select every role; triples select exactly their role, with an empty
  suffix selecting untyped edges. Existing flags and `freezeHidden` are
  additive.
- Removed targets fail explicitly. Remapped output neurons and synapse UUID
  endpoints must follow the same mapping as the selected targets; numeric
  endpoints alone lose to UUID-first loading. Output array order follows target
  IDs because loading assigns canonical output IDs by array position.
  Supplied-ID admission remains on.

### Undiscoverable Facts

- Loading resolves UUID endpoints before numeric IDs and assigns output IDs by
  position. Updating numeric endpoints alone left swaps ineffective.
- Missing metadata ID arrays disable positional mapping. An output that survives
  adaptation keeps its UUID and its incoming connections.

## Evidence

Backend serialisation change; no visual surface changed.

- #4438: Checkpoint freeze lists use runtime neuron IDs that do not survive
  export, so frozenNeuronIds is silently ignored on import.
- `test/transfer/Checkpoint.ts::checkpoint runtime freeze targets survive JSON round-trip`
  verifies selected and unselected neurons/synapses through both import paths.
- `test/creature/NeuronIdAdmission_test.ts::checkpoint freezes follow structural IDs across both import shapes`
  continues to protect legacy supplied-ID remapping and repeated imports.

```mermaid
flowchart LR
    R[Runtime selections] --> E[Resolve against live creature]
    E --> V[Version 2 UUID targets]
    L[Version 1 targets] --> A[Resolve unique UUIDs or original aliases]
    A --> V
    V --> M[Map task UUID endpoints]
    M --> C[Validate targets and apply frozen flags]
```

## Test Plan

Both review regressions raised `TopologyError` on the reviewed revision and pass
after the fixes in `test/transfer/Checkpoint.ts`. One expands the input count
without metadata ID arrays and checks the frozen output and hidden connection.
The other imports version 1 UUID pairs and triples, checks the unselected edge
and rejects an unknown UUID. The IF fixture also checks that a legacy role
triple freezes only the selected role.

### Existing test changes

- `test/transfer/Checkpoint.ts::exportCheckpoint - produces valid checkpoint with metadata`
  now expects version 2 because version 1 was the numeric freeze format. The
  metadata assertions remain.
- `test/transfer/Checkpoint.ts::checkpoint export includes frozen neuron/synapse keys`
  replaces the numeric wire list with UUIDs and selects a real runtime edge
  because the old direct input-to-output edge was absent from the fixture. Both
  list-length checks remain.
- `test/docs/ApiReferenceSourceFacts.ts::INTEROP: exportCheckpoint freezes neurons named by frozenNeuronIds`
  still passes a live hidden ID and now checks the exported UUID in place of the
  obsolete runtime ID.
- `test/creature/NeuronIdAdmission_test.ts::checkpoint freezes follow structural IDs across both import shapes`
  explicitly sets version 1 because new exports default to version 2. It keeps
  the repeated import and supplied-ID checks for both task shapes.

## Merge verification

The merged tree uses package version `9.1.100`, one patch above Develop's
`9.1.99`. A separate round-trip check without freeze lists swapped two inputs
and two outputs and verified the destination biases and every edge weight.

Across the checkpoint, import shape, neuron ID admission, API reference, neuron
UUID and semantic version suites, 111 tests passed locally. Three training tests
failed at native library setup because `libneat_ai_backpropagation` was
unavailable. The full quality gate also requires `rust_scorer`, which was absent
locally. Native verification remains with CI.
