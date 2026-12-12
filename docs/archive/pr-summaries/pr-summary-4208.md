# PR Summary — Issue #4208

## Summary

`creatureForDataset` zeroed every synapse out of a dead (constant) input and
returned the creature with those exact-zero edges still in it. That is a
TypeScript producer that manufactures persisted zero edges. The zeroing batch
now ends by handing the creature to the canonical Rust safe compaction
(`coreCompactCreature`, mode `safe`). Rust removes the zero edges, applying its
own role, aggregate and last-inbound guards and orphan cascade. A core refusal
throws a `TopologyError`; there is no fallback. Most of the remaining scope can
only be delivered once NEAT-AI consumes a released core bundle that contains
NEAT-AI-core #908, and this sandbox cannot download one (see below). Part of
#4208.

## Spec

### Intent and Rationale

- Rust owns every zero-edge decision. The factory keeps only its weight decision
  (zero the dead input) and calls the existing Rust safe compaction at the end
  of that edit batch, before the creature's UUID is computed or it is scored. It
  does not filter in TypeScript.
- The call uses `coreCompactCreature` directly, not `Creature.compact()`.
  `compact()` tags the result `approach=compact` and `old-neurons`, which would
  mislabel a newborn creature.

### Essential Design Decisions

- A core refusal fails loud with `TopologyError("INVALID_STATE")` and the core
  reason and message. A `noOp` keeps the creature as built.
- `delete creature.uuid` runs right after the weight edit (AGENTS.md: every
  mutation sheds identity), and the result is reloaded through `loadFrom`.
- `FineTune` was deliberately not wired. Its zero-weight alignment probes
  (`addMissingSynapses`) can survive into the tuned creature. But the TS
  compaction adapter (`src/compact/CompactCreature.ts`, `candidate`) deletes
  `memetic`, and pinned core's safe mode drops it too. That record is the
  generation and ancestry fine-tune exists to produce, so routing through
  compaction would change memetic behaviour, which the issue forbids ("Do not
  alter temporary optimiser probe semantics").
- `fix()`'s TS zero filter and random inbound repair were left in place. The
  pinned core offers only the whole `safe` / `aggressive` pipeline, `postPrune`
  (cleanup only) and narrow modes (`mergeDuplicates`, `cleanupOrphans`,
  `removeHidden`, `simplify`, `tracedConstants`). None runs
  `prune_zero_weight_synapses` alone. Per the issue, that capability must come
  from core first.

### Undiscoverable Facts

- The worker's record:
  `Intent revalidation: unverified — reviewed Develop@e6f571e95400 — since 2026-12-05T00:34:24Z (issue opened)`.
  The worker's check was unverified, so it was redone with
  `gh api commits?path=`. Two commits touch `src/compact/CompactUnused.ts`:
  `74d13de5` (route compaction through core) and `188f03ab` (#4226). Nothing
  touches `src/creature/CreatureMutation.ts`,
  `src/propagate/SyntheticSynapses.ts` or `INTENT.md`. Classification:
  **actionable**. The listed commits are the migration this issue builds on and
  supersede none of it.
- NEAT-AI still pins core `ca0a73d` (2026-12-05). NEAT-AI-core #908 landed as
  core PR #935 (merge `692f1c5`, 2026-12-12) and first shipped in v0.35.3. The
  current Develop head and v0.37.4, `4e152aa8352ac94116fdb93a8b65621ca2171c40`,
  publishes `wasm-bundle-4e152aa…` with a wasm64 asset and sidecar. The pinned
  bundle therefore still has the random zero-weight reconnect in
  `traceDependent` removal. After #935, `reconnectDraws` (sent by
  `src/compact/CompactUnused.ts`) is accepted but ignored.
- In this sandbox, every download from `release-assets.githubusercontent.com`
  returns HTTP 403 Forbidden: `gh release download`,
  `gh api …/releases/assets/<id>` and `curl`
  (`CONNECT tunnel failed, response 403`). The bundle is not in the core tree,
  and `build.sh` requires the release sidecar to advance the rev. The released
  artifact could not be vendored, and nothing could be verified against it.
- `./quality.sh` needs the native `rust_scorer`. It was built from a
  `NEAT-AI-scorer` clone under `/tmp` and passed via `--rust-scorer-bin`.

## Evidence

Backend-only change; no UI files touched.

Producer-boundary audit at the head, built from a `graft_find_all` search of
`src/` for zero-weight writes (`weight: 0`, `.weight = 0`, `connect…(…, 0)`)
plus reading each compaction caller:

| Boundary                                   | Where                                                                          | Status                                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Dataset factory dead-input zeroing         | `src/architecture/CreatureFactory.ts` `creatureForDataset`                     | **Wired in this PR**: Rust safe compaction after the batch                                                                    |
| Trace-dependent unused-neuron removal      | `src/compact/CompactUnused.ts`                                                 | Already Rust; zero reconnect gone only once the pin advances past core #935                                                   |
| Backprop commit                            | `src/architecture/training/TrainingTeardown.ts`, `TrainingPredictiveCoding.ts` | Already Rust (`selectCompactVariant(compactVariants)`)                                                                        |
| Synthetic probes                           | `src/propagate/RemoveSyntheticSynapses.ts`                                     | Near-zero untyped probes zeroed, then Rust `compactVariants`; TS threshold left (score-verified near-zero is core #895, open) |
| `fix()` zero filter, random inbound repair | `src/creature/CreatureMutation.ts`                                             | Not replaced: no narrow Rust zero-prune mode in the pinned core                                                               |
| Fine-tune alignment probes                 | `src/blackbox/FineTune.ts` `addMissingSynapses`                                | Not wired: compaction would drop `memetic`                                                                                    |
| Discovery replay descriptor                | `src/discovery/ReplayEntryApplication.ts`                                      | Not a synapse write (a `weight: 0` field on a removal candidate)                                                              |

```mermaid
flowchart LR
    S[scanTrainingData] --> Z[zero dead-input synapses]
    Z --> U[delete creature.uuid]
    U --> R{{coreCompactCreature safe}}
    R -- changed --> L[creature.loadFrom]
    R -- noOp --> K[keep creature]
    R -- refused --> E[throw TopologyError]
```

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — Audit connect/connectBatch, direct array insertion, import/load,
  mutation, crossover, CRISPR/discovery application, fine tune, backprop commit
  and worker population boundaries that still exist after migration. Call the
  released Rust producer/finalisation API at appropriate completed edit/update
  batch boundaries before UUID/cache/scoring/promotion; never duplicate weight
  selection, pruning, orphan traversal, role/aggregate tests, replacement/repair
  or near-zero logic in TS. If API lacks a capability, raise/fix in core Rust
  first, not in TS. — evidence: `src/architecture/CreatureFactory.ts`
  `creatureForDataset`; audit table above — reviewer: partial — reason:
  external: only the dataset-factory boundary is wired. `fix()` needs a narrow
  exact-zero prune mode added to NEAT-AI-core's `compact_creature_json.rs` and
  released. Consuming that release, like the #935 pin, needs
  `./build.sh --rev <release sha>` on a host whose proxy allows
  `release-assets.githubusercontent.com`. Fine tune needs a memetic-preserving
  finalisation. Crossover, mutation, import/load, CRISPR and worker-population
  boundaries were covered only by the zero-literal search, not audited in depth.
- **missing** — Historical evidence in retired CompactUnused.ts (zero random
  replacement), CreatureMutation.ts fix() (non-role-aware zero filtering and
  random inbound repairs), and SyntheticSynapses.ts (temporary probes) is for
  Rust regression coverage in #908, not instructions to enhance those TS
  algorithms. Replace any remaining overlapping TS structural rule with the Rust
  call and delete the obsolete implementation and obsolete
  implementation-specific tests after preserving coverage in Rust. — reviewer:
  missing — reason: external: `fix()`'s zero filter has no narrow Rust
  counterpart in pinned core `ca0a73d`, and no newer bundle can be downloaded
  here (403 from the release asset host). Next step on a host with asset access:
  `./build.sh --rev 4e152aa8352ac94116fdb93a8b65621ca2171c40`, then replace the
  `fix()` rule once core exposes the zero prune alone.
- **missing** — Keep only necessary API conversion, orchestration, lifecycle
  hooks and integration tests. Verify exact signed zero, cancellation, f32
  underflow, recursive cleanup, role/aggregate exceptions, idempotence,
  cache/metadata, legacy import, actual scorer input and performance using
  released Rust artifacts. — evidence: `test/architecture/CreatureFactory.ts`
  (exact and signed zero, no fallback, live-input control) — reviewer: partial —
  reason: external: verification "using released Rust artifacts" needs the #935
  bundle vendored, which this sandbox cannot download (HTTP 403). Recorded as
  missing, not partial, because the remaining checks all depend on that
  artifact.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Principle 1 ("fail for the right reason"): the control test
  used records with no dead input, so it never reached the Rust compaction it
  claimed to control for — evidence: `test/architecture/CreatureFactory.ts:363`
  — reason: fixed in this diff. The control now has dead input 1 beside live
  inputs 0 and 2 and was observed red against base production code.
- **clean** — Creature UUID rule (`delete creature.uuid` after the weight edit;
  reload through `loadFrom`), neuron UUID stability (UUID-only export), semantic
  version untouched, principle 7 no fallback (refusal throws), typed errors from
  `src/errors/`, `loadFrom` validate default, what-not-how tests, no timing or
  `Deno.env` in tests, logging policy, Australian English. Optional notes taken
  up: the doc comment now says safe mode may also apply its other exact folds.

## Test Plan

- `test/architecture/CreatureFactory.ts`
  - Edited: `creatureForDataset: zeroes synapses out of dead inputs` is renamed
    `creatureForDataset: Rust finalisation removes zeroed synapses out of dead inputs (Issue #4208)`.
  - Obsolete: the old assertion that every synapse from dead input 0 has weight
    `0`, which the issue makes untrue (no manufactured zero edge may persist).
  - Replaced with: no synapse has weight `0` (which also catches `-0`), and none
    leaves input 0.
  - Kept: the "live inputs must keep some non-zero synapses" assertion.
  - Added: `validate()` and finite activations on every record.
- Added
  `creatureForDataset: Rust finalisation keeps live-input synapses while removing the dead input's (Issue #4208)`:
  - Fixture: dead input 1 between live inputs 0 and 2.
  - Asserts no synapse leaves input 1, non-zero synapses leave inputs 0 and 2,
    and no zero weight survives.
- Red against base: with the production file restored to `origin/Develop`, both
  tests failed:
  - `zero-weight synapse persisted: 0 -> 3`
  - `synapse from dead input 1 persisted: 1 -> 3`

  Green at head over three runs (37 passed).
- `./quality.sh --rust-scorer-bin=<built rust_scorer>` on the head after merging
  `origin/Develop`:
  `ok | 10931 passed (5 steps) | 0 failed | 55 ignored (10m26s)`.

## Not done / remaining risk

- The released core artifact containing #908 is not vendored, so the
  trace-dependent removal path still runs the pinned core's zero reconnect.
- `fix()` and `FineTune` boundaries are unchanged.
- Mutation, crossover, import/load, CRISPR and worker-population boundaries were
  covered only by the zero-literal search, not audited in depth.
- `creatureForDataset` now runs core's whole safe pipeline on a fresh seed. That
  pipeline's folds are exact, but any newborn with a dead input may come out
  structurally different from before.
