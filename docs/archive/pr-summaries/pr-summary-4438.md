## Summary

Checkpoint version 2 persists freeze selections by wire UUID, retaining runtime
IDs in the export options. Imports reject malformed, unmatched or unrecoverable
freeze targets instead of losing protections. Input/output remapping carries the
UUID endpoints and freeze selections together. Remapped outputs are ordered by
canonical target position before loading, so learned content and protections
arrive at the same destination.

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
- Version `1.0.0` is converted only using unambiguous original payload aliases
  (including canonical inputs/outputs). Missing structural aliases require
  re-export from the live source; guessing UUID hashes cannot recover them.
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

- Intent revalidation: review — reviewed Develop@7fee87da8897 — since
  2026-12-26T19:55:15Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: actionable. Read commit
  `6939c196c768` through the API and PR #4436: its supplied-ID remapping does
  not resolve runtime selections at export. `INTENT.md` is absent.
- The JSON round-trip regression failed against unchanged production code with
  `false` instead of `true` for the selected hidden neuron's frozen flag, then
  passed after the fix. No test doubles were involved.
- Required item 1 reproduced at the prior head: strengthening the output-swap
  regression with deterministic biases failed with actual `20`, expected `10`.
  Canonical target ordering fixes both reported locations: the remapping helper
  and its existing `importCheckpoint` caller now keep learned content together
  with mapped freeze selections. The strengthened regression passes after the
  fix, covering output-only and combined input/output swaps.
- The container lacks `rust_scorer` and `libneat_ai_backpropagation`; the full
  quality gate and native training tests cannot complete here.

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
    L[Version 1 targets] --> A[Resolve original unambiguous aliases]
    A --> V
    V --> M[Map task UUID endpoints]
    M --> C[Validate targets and apply frozen flags]
```

## Test Plan

- Added six behavioural tests in `test/transfer/Checkpoint.ts`: JSON round-trip;
  malformed and unmatched targets on export/import; legacy recovery, ambiguity
  and rejection; explicit input/output swaps and removed inputs; typed/untyped
  role selection and pair semantics; empty selections with existing frozen flags
  and `freezeHidden`. The swap regression now uses biases 10/20, distinct squash
  functions and deterministic edge weights. It checks each selected learned
  output and edge at the mapped destination, and verifies the other content
  remains unfrozen, for both output-only and combined input/output swaps.
- Updated existing version/list expectations for the issue's requested UUID
  persistence. The old export test used a nonexistent edge; it now selects a
  real runtime edge and retains its list-length assertions. The new round-trip
  test checks the protections actually take effect. `ApiReferenceSourceFacts.ts`
  checks the UUID result of the unchanged runtime option.
- The admission fixture now explicitly declares legacy version 1; its assertions
  on frozen elements, repeated imports and both task shapes remain intact.
- Passed:
  `deno test -A test/transfer/Checkpoint.ts --filter '/checkpoint|importCheckpoint|round-trip|shallowClone|freezeHiddenLayers|unfreezeAll/'`
  — 21 passed, 3 native training cases filtered out.
- Passed:
  `deno test -A test/creature/NeuronIdAdmission_test.ts test/docs/ApiReferenceSourceFacts.ts test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts`
  — 52 passed. Both targeted commands were re-run after the output-order fix (73
  tests passed in total).
- Passed: targeted `deno fmt --check`, `deno lint`, and `deno check` on changed
  TypeScript files; `git diff --check`.
- Observed full checkpoint-file run: three existing training tests fail with
  `RustTrainDirError: trainDir requires libneat_ai_backpropagation, which was not found or failed to load.`
- `timeout 240 ./quality.sh < /dev/null` failed at native preflight:
  `Native rust_scorer is required (quality.sh default) but was not found.` The
  gate was re-run after the output-order fix and stopped at the same preflight;
  it was not skipped or reported as passed.
- No twinned freeze conversion rule found. No dependencies or external calls
  added by this implementation. Invalid selections raise typed `INVALID_STATE`
  errors; no credentials or hidden paths staged.

## Merge verification

Full quality and native training verification remain pending in an environment
with the required native scorer and backpropagation library. No PR created and
no push performed: this executor was assigned local commits only.

Not checked: complete quality suite and native training success, due to the
missing native dependencies above. Remaining compatibility risk: unrecoverable
legacy freeze selections now fail explicitly and need re-export.
