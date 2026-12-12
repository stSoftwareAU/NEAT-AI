# PR Summary — Issue #4208

## Summary

`creatureForDataset` zeroed every synapse out of a dead (constant) input and
returned the creature with those exact-zero edges still in it. That is a
TypeScript producer that manufactures persisted zero edges. The zeroing batch
now ends by handing the creature to the canonical Rust safe compaction
(`coreCompactCreature`, mode `safe`). Rust removes the zero edges, applying its
own role, aggregate and last-inbound guards and orphan cascade. A core refusal
throws a `TopologyError`; there is no fallback. A follow-up pass traced every
boundary the issue names (audit table below) and added integration tests. Most
of the remaining scope needs two things first: a released core bundle that
contains NEAT-AI-core #908, which this sandbox cannot download, and a narrow
exact-zero finalisation mode in core, which does not exist yet. Part of #4208.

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
- **Seed warm-up lock (Issue #2828).** When `options.warmupGenerations > 0`, the
  factory zeroes the dead input's edges as before but defers the Rust safe
  compaction. A fresh seed has no `currentGeneration`, so
  `isSeedWarmupStructuralLockActive(warmupGenerations, 0)` is true by design
  ("never prune a warm-up seed before we can prove the window has elapsed"). The
  pinned core `safe` pipeline has no warm-up check, so the factory must not call
  it while locked. The zeroed edges stay present and trainable, and the
  `warmupGenerations` tag is kept. The graph decision stays in Rust: the factory
  only chooses not to ask yet. Scope deferred: nothing finalises a warm-up
  seed's zero edges once the lock lifts, since no later boundary calls Rust for
  them (see "Not done").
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
  `removeHidden`, `simplify`, `tracedConstants`, `traceDependent`). None runs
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
- A later pass (2026-12-12) retried
  `gh release download wasm-bundle-8cd2525… -p wasm_activation-wasm64-pkg.tar.gz.sha256`
  and got the same 403. That host has no `rustup` or `wasm-pack`, so a wasm64
  bundle could not be built locally either.
- Core's `compact_creature` JSON ABI has no stand-alone exact-zero prune, either
  at the pinned `ca0a73d` or at the latest `8cd2525`. The only mode added since
  the pin is `repairInward`, which coalesces one target's inward rows. The
  pipeline step `pruneZeroWeightSynapses` runs only inside `safe`. So `fix()`
  cannot be moved to Rust until core adds that mode. Creating a core issue for
  it from this run was refused (`WRITE_REPO_BLOCKED`: the run's allowlist covers
  NEAT-AI only). The request is written up under "Not done" for the reviewer to
  raise. Core #909 tracks the family-wide gate, but it has no narrow-mode ask.
- Probe against the pinned bundle: a `1e-46` weight is non-zero in f64 but
  rounds to exactly `0` in the scorer's f32. Core `safe` returns `noOp` on it,
  so it persists. That f32-underflow case is core's to settle (#908 or #895). It
  is not filtered in TypeScript.

## Evidence

Backend-only change; no UI files touched.

Producer-boundary audit at the head. Each boundary the issue names was traced
from the zero-weight writes (`weight: 0`, `.weight = 0`, `connect…(…, 0)`) and
through every path that hands a creature on to UUID, scoring or promotion. "TS
`fix()`" removes zero (`-0` too) and non-finite weights, except an output's last
inbound edge.

| Boundary                                    | Where                                                                                               | Can an exact zero persist?                                             | Finalisation before UUID/score                                                              |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Dataset factory dead-input zeroing          | `src/architecture/CreatureFactory.ts` `creatureForDataset`                                          | No                                                                     | **Wired in this PR**: Rust `safe` after the batch                                           |
| `connect` / `connectBatch`                  | `src/Creature.ts:851-990`                                                                           | Accepts 0; the caller decides                                          | Primitive; finalisation belongs to the caller's batch                                       |
| Constructor without `layers`                | `src/Creature.ts:537-539` (random immigrants)                                                       | Only on a draw of exactly 0                                            | None                                                                                        |
| Import / load                               | `src/creature/CreatureSerialization.ts:871-901`                                                     | Yes, kept (finite check only)                                          | None, by design (`validate: false` hot path, AGENTS.md)                                     |
| Mutation                                    | `src/mutate/*`, `src/NEAT/Mutator.ts:591-596`                                                       | Only by `ModWeight` cancelling to 0, or core's `SubConnection` IF edge | TS `fix()` when the mutation changed the creature                                           |
| Crossover (standard)                        | `src/architecture/Offspring.ts:539-597`                                                             | Parent zeros are copied                                                | None in breed; only a later mutation's `fix()`                                              |
| Crossover (input-weight, subgraph)          | `src/breed/InputWeightCrossover.ts:228`, `SubgraphTransplant.ts:361`                                | A blend can cancel to 0                                                | TS `fix()`                                                                                  |
| Module graft                                | `src/transfer/CompactModuleGraft.ts:518-521` `ensureBoundaries`                                     | No zero, but adds `0.001` placeholder edges                            | None                                                                                        |
| CRISPR `cleaveDNA`                          | `src/reconstruct/CRISPR.ts:477,615,633`                                                             | Yes (a DNA weight of 0 is accepted)                                    | None (validate and compile gate only)                                                       |
| Discovery application, replay               | `src/ErrorGuidedStructuralEvolution/*`, `src/discovery/CandidateApplicationOps.ts:465-467`          | Only if a supplied weight or delta is 0                                | Core prune where it removes; TS `fix()` only on validate failure                            |
| Fine tune alignment probes                  | `src/blackbox/FineTune.ts:222-224` `addMissingSynapses`                                             | Written as 0                                                           | TS `fix()` in `acceptCandidate`                                                             |
| Synthetic probes                            | `src/propagate/SyntheticSynapses.ts:158`, `RemoveSyntheticSynapses.ts:57-80`                        | Zeroed, then kept if core refuses or answers `noOp`                    | Rust `compactVariants` (`selectCompactVariant`)                                             |
| Backprop commit                             | `src/architecture/training/TrainingTeardown.ts:276-285`, `src/creature/CreatureTraining.ts:283-291` | Possible: no zero snap after the Rust weight update                    | None on the trained creature; Rust compaction makes only a separate optional `compact` copy |
| Trace-dependent unused-neuron removal       | `src/compact/CompactUnused.ts`                                                                      | Pinned core still adds its zero reconnect                              | Already Rust; the reconnect is gone once the pin passes core #935                           |
| Worker population (breed and train handoff) | `src/multithreading/workers/WorkerProcessor.ts:357-359,629-651`, `src/NEAT/Neat.ts:1708-1727`       | Carries the zeros above; the population seed keeps imported zeros      | None at the handoff; TS `fix()` on each clone, not on the seed                              |

Wiring core `safe` into the rows not yet finalised was rejected. `safe` runs
every fold, not only the zero prune, and it drops `memetic`. On breed, train,
load and CRISPR it would restructure every creature and erase lineage. Core #909
also asks for a "cheap batch boundary, not repeated full graph compaction".
These rows need the narrow core mode described under "Not done" first, as the
issue directs.

```mermaid
flowchart LR
    S[scanTrainingData] --> Z[zero dead-input synapses]
    Z --> U[delete creature.uuid]
    U --> R[coreCompactCreature safe]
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
  `creatureForDataset`; the per-boundary audit table above (now traced in depth
  for every named boundary) — reviewer: partial — reason: only the
  dataset-factory boundary is wired, and it uses pinned core `ca0a73d`, which
  predates #908. Wiring the other boundaries needs a narrow exact-zero
  finalisation mode that core lacks. The core issue asking for it could not be
  filed from this run (`WRITE_REPO_BLOCKED`); it is drafted under "Not done".
- **missing** — Historical evidence in retired CompactUnused.ts (zero random
  replacement), CreatureMutation.ts fix() (non-role-aware zero filtering and
  random inbound repairs), and SyntheticSynapses.ts (temporary probes) is for
  Rust regression coverage in #908, not instructions to enhance those TS
  algorithms. Replace any remaining overlapping TS structural rule with the Rust
  call and delete the obsolete implementation and obsolete
  implementation-specific tests after preserving coverage in Rust. — reviewer:
  missing — reason: `fix()`'s zero filter and
  `ensureInboundConnectionsWithRandomSynapses` remain. Core has no stand-alone
  zero-prune mode, at `ca0a73d` or at `8cd2525`. The pinned core still adds its
  trace-dependent zero reconnect, and the #935 bundle cannot be downloaded here
  (HTTP 403). Synthetic probes still persist when core refuses or answers
  `noOp`.
- **partial** — Keep only necessary API conversion, orchestration, lifecycle
  hooks and integration tests. Verify exact signed zero, cancellation, f32
  underflow, recursive cleanup, role/aggregate exceptions, idempotence,
  cache/metadata, legacy import, actual scorer input and performance using
  released Rust artifacts. — evidence: `test/architecture/CreatureFactory.ts`
  "Issue #4208" tests (exact zero and `-0`, idempotence `noOp`,
  uuid/semanticVersion/tags, dead input with no outward synapse, predictions
  kept) — reviewer: partial — reason: cancellation, f32 underflow (`1e-46`
  observed to persist under pinned core), recursive cleanup, IF and aggregate
  exceptions, legacy import and performance are not verified. Nothing was run
  against a released bundle containing #908.
- **unrequested** — `creatureForDataset` runs core's whole `safe` pipeline, not
  only a zero prune — reviewer: unrequested — reason: no narrower core mode
  exists. Safe mode's folds are exact and behaviour-preserving; the effect is
  listed as a remaining risk.
- **unrequested** — `docs/archive/handover/issue-4208.md` — reviewer:
  unrequested — reason: the worker writes this handover note when a run is
  interrupted; it is a process record, not part of the change.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Principle 1: the dead-input-reach test passed without the
  change, because a zero weight already blocks the input — evidence:
  `test/architecture/CreatureFactory.ts` "the dead input has no outward synapse"
  — reason: fixed in this diff. It now asserts `outwardConnections(1)` is empty
  and fails on base.
- **violation** — Principle 1 / over-claiming name: the identity test passed on
  base while claiming to cover finalisation — evidence:
  `test/architecture/CreatureFactory.ts` "… (regression guard, Issue #4208)" —
  reason: fixed in this diff. It is renamed and documented as a regression
  guard.
- **violation** — Over-claiming name: the "signed zero across the JSON wire"
  test cannot carry a sign, because `JSON.stringify(-0)` is `"0"`, and it pins
  the bundle, not the change — evidence: `test/architecture/CreatureFactory.ts`
  "core safe compaction (pinned bundle) removes a -0 weight, sent as 0 over JSON
  …" — reason: fixed in this diff. It is renamed and commented.
- **violation** — Principle 1 (earlier pass): the control test had no dead input
  — evidence: `test/architecture/CreatureFactory.ts` "keeps live-input synapses"
  — reason: fixed in this diff, and its comment no longer calls it a control.
- **clean** — Typed `TopologyError` from `src/errors/`; no `console.*`, timing
  APIs, `Deno.env` mutation or source grepping; principle 7 (no fallback);
  Creature UUID rule (`delete creature.uuid`, `loadFrom` as safe harbour);
  neuron UUID stability; `semanticVersion` preserved; Australian English; lint
  clean. Optional notes not taken up:
  - the vacuous-precondition guard for input 0;
  - an injected-refusal test (it would need a `compactFn` seam);
  - deleting `memetic` on `noOp` (a fresh seed has none).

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
  `creatureForDataset: a warm-up seed keeps its trainable topology and warm-up tag (Issues #2828, #4208)`:
  a dead-input fixture with `warmupGenerations: 25` keeps the
  `warmupGenerations` tag `25`, keeps the dead input's synapses at weight `0`,
  holds more synapses than the same seed built without warm-up, and validates.
  It answers the review finding that finalisation bypassed the warm-up lock.
- Added
  `creatureForDataset: Rust finalisation keeps live-input synapses while removing the dead input's (Issue #4208)`:
  - Fixture: dead input 1 between live inputs 0 and 2.
  - Asserts no synapse leaves input 1, non-zero synapses leave inputs 0 and 2,
    and no zero weight survives.
- Red against base: with the production file restored to `origin/Develop`, both
  tests failed:
  - `zero-weight synapse persisted: 0 -> 3`
  - `synapse from dead input 1 persisted: 1 -> 3`

  Green at that head over three runs (37 passed; the file now has 42 with the
  follow-up tests below).
- Added in the follow-up pass (`test/architecture/CreatureFactory.ts`, shared
  fixture `deadMiddleInputRecords`, dead input 1). All run against the pinned
  released bundle:
  - `Rust finalisation is idempotent — a second safe compaction is a no-op`:
    `coreCompactCreature` `safe` on the factory's output answers `noOp`.
  - `the finalised creature round-trips to the same uuid, keeps semanticVersion and carries no compaction tags (regression guard)`:
    `makeUUID` equals that of a clean `fromJSON` reload. `semanticVersion` is
    `4.0.0`. There is no `approach` or `old-neurons` tag. It is named a
    regression guard because it passes on base too.
  - `after Rust finalisation the dead input has no outward synapse, so its value cannot change activations`:
    `outwardConnections(1)` is empty. Setting the dead input to `-5`, `0.5` or
    `1e6` leaves every activation unchanged.
  - `core safe compaction (pinned bundle) removes a -0 weight, sent as 0 over JSON, from a target with siblings and keeps predictions`:
    this pins the vendored bundle, not the factory change. `JSON.stringify(-0)`
    is `"0"`, so core sees `+0`. The edge is removed (`changed`), and
    activations match the creature before compaction within `1e-6`.
  - Red against base (production file restored to `origin/Develop`): 4 failed.
    Those are the two earlier tests, the idempotence test and the dead-input
    outward-synapse test. The regression-guard and pinned-bundle tests pass on
    base, as their names say. Green at head: `ok | 42 passed | 0 failed`.
  - Standards-review follow-ups: the second dead-input test's comment no longer
    calls itself a control.
  - `deno test -A test/wasm/CompactCreature.ts test/architecture/CreatureFactory.ts`:
    `ok | 159 passed | 0 failed`.
- `./quality.sh --rust-scorer-bin=<built rust_scorer>` on the head after merging
  `origin/Develop`:
  `ok | 10931 passed (5 steps) | 0 failed | 55 ignored (10m26s)`.

## Not done / remaining risk

- The released core artifact containing #908 is not vendored, so the
  trace-dependent removal path still runs the pinned core's zero reconnect.
- `fix()` and `FineTune` boundaries are unchanged. CRISPR, standard crossover,
  the backprop commit, import/load and the worker population seed have no
  finalisation, and so can persist an exact zero (audit table above). The module
  graft adds `0.001` placeholder edges.
- **Core issue to raise** (this run could not; `WRITE_REPO_BLOCKED`). Title:
  "Expose a narrow exact-zero finalisation mode in compact_creature for NEAT-AI
  fix() and fine tune". The new native and WASM mode should run only
  `prune_zero_weight_synapses` (with its role, aggregate and last-inbound
  guards) plus the #894 fixed-point orphan cleanup. It must fabricate no
  replacement edge (#908), keep or report `memetic`, and answer `noOp` on a
  clean creature. It should also settle whether a weight that rounds to `0` in
  f32 counts as exact zero. With that released, `fix()`'s zero filter and
  `ensureInboundConnectionsWithRandomSynapses` can be deleted, and the rows not
  yet finalised can call it at their batch boundary.
- Not verified here: cancellation, f32 underflow (observed to persist under the
  pinned core), recursive cleanup, IF and aggregate exceptions, legacy import
  and performance, all against a released bundle that contains #908.
- A warm-up seed (`warmupGenerations > 0`) keeps its zeroed dead-input edges.
  Nothing finalises them when the lock lifts, so they persist until a later
  mutation's `fix()` removes them. Closing that needs the narrow core mode
  above.
- `creatureForDataset` now runs core's whole safe pipeline on a fresh seed. That
  pipeline's folds are exact, but any newborn with a dead input may come out
  structurally different from before.
