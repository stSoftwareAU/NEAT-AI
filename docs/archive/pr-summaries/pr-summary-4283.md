## Summary

Refreshed the seed-finalisation verification record and replaced private-archive
links with self-contained evidence. The production fixes are already delivered;
fixed-release field verification remains external and missing. Part of #4283.

## Spec

### Intent and Rationale

- The implementation is already delivered by PR #4293 and the core pin in PR
  #4341. Existing passing tests confirm that work; this run adds no repair
  algorithm or speculative performance change.
- Closing evidence remains missing external verification: the available logs do
  not contain the required sampler run on NEAT-AI 9.1.43 or later.

### Essential Design Decisions

- Preserve `finaliseCooperatively` as the shared scheduling boundary for
  immediate and deferred seeds. `continueEvolution` checks abandonment before
  and after the cooperative yield; `seed-finalise` reports each admitted
  creature's progress before its synchronous finalisation.
- Keep exact-zero and non-finite repair in core. A TypeScript `weight === 0`
  pre-check would not express that contract, including f32-underflow weights.
- Neither exhausted time-deferrals nor the absence of a new failure establish
  resolution. No resolution or time-deferral marker is emitted.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@2120fc1943cf — since
  2026-12-15T09:06:53Z (issue opened) — 1 overlapping, 0 cited by an owner, 1
  delivered by this issue — INCOMPLETE: `Mac-Ultra-M2-portfolio.log` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked; `Neat.ts` is named without a directory and is not a file at the root
  of Develop, so it was not checked; `work.report` is named without a directory
  and is not a file at the root of Develop, so it was not checked.
  Classification: **partially superseded**; the implementation criteria are
  delivered, while closing evidence is external and missing.
- Completed the omitted checks through GitHub APIs: the resolved
  `src/NEAT/Neat.ts` history contains #4287 (`4d968411`) and #4293 (`456a319d`).
  Neither `src/wasm/WasmCompactCreature.ts` nor
  `test/fixtures/LargeCreatureFixture.ts` changed since issue creation. The
  default-branch tree contains no `INTENT.md`, and its history query is empty.
  Log history was checked separately in the authorised downstream archive.
- Graft tools were not exposed in this session; targeted repository reads were
  used instead. No reviewer agents were dispatched because this executor was
  explicitly instructed not to delegate. The assessments below are local
  verification, without independent-review provenance markers.

## Evidence

The production source and tests match Develop revision
`2120fc1943cf6aa9637c433a33aee0d375aba2c0` (NEAT-AI 9.1.43).

- [PR #4293](https://github.com/stSoftwareAU/NEAT-AI/pull/4293), merge
  `456a319d82a9cba8d61346708e89a640a6b0a1e5`: both batches use
  `src/NEAT/Neat.ts:1606`. `populatePopulation` stops before deduplication on
  abandonment; `src/NEAT/NeatEvolution.ts:300` stops before fitness when the
  deferred batch is abandoned.
- [PR #4341](https://github.com/stSoftwareAU/NEAT-AI/pull/4341) pins core
  `8650112bdbbf14ce028ecbcc3664d0043ac6fc14`, which includes merged core
  [PR #1058](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1058). At that
  pin, `neat-core/src/prune_cleanup.rs:1214` builds the inward index outside the
  IF loop. GitHub's comparison reports that pin two commits ahead of the #1058
  merge, with none behind.
- The committed bundle revision matches `deno.json`; all four files pass
  `sha256sum -c content-manifest.sha256` from `wasm_activation/pkg`. GitHub's
  wasm64 release-asset digest matches `neatCore.assetSha256`:
  `7d32aa4ce9da2b599dfe912734dcca8ee03fed711e6ee19edd1b54b26f06e73f`. The
  independent archive/sidecar download failed with `Forbidden`, so a
  byte-for-byte release-archive comparison was not completed.
- [Release 9.1.43](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.43)
  was published at 2026-12-21T02:36:16Z.
- Resolved the native prerequisites without changing production code:
  `rust_scorer` 1.1.123 built with
  `cargo build --locked --release -p rust_scorer --bin rust_scorer` from scorer
  revision `0ddb450445790e5c6e300fd48f73367630160716`;
  `libneat_ai_backpropagation` 0.1.63 built with
  `cargo build --locked --release -p neat_ai_backpropagation --lib` from trainer
  revision `39ff513cf37cfa3699f8d68fb1a8a6c0e4a63fb9`. The scorer's `--help`
  succeeded, and `scripts/check_native_backprop_train.ts` loaded ABI 1 and
  verified deadline capability v1.

`deno bench -A bench/IfHeavyFinaliseLargeCreature.ts` completed on shared,
parallel ARM64 Linux (Deno 2.9.9). These timings are indicative, not assertions
or evidence of behaviour on the specified Mac. The IF fixture has 13,284
neurons, 79,280 synapses and 7,490 IF neurons.

| Operation                               |  Average |
| --------------------------------------- | -------: |
| `finaliseExactZero` (IF-heavy)          | 284.1 ms |
| `fix({ forwardOnly: true })` (IF-heavy) | 392.4 ms |
| `finaliseExactZero` (all-TANH control)  | 200.7 ms |

The available downstream deployment evidence does not establish a fixed-release
run:

- Downstream Develop revision `0650b257531b7869d6197c3c321506fc4b0ae713`,
  version 1.2.202, still pins `jsr:@stsoftware/neat-ai@9.1.42` in `deno.json`.
- Archive snapshot `a7d8486c47498655c0ff17daa6e4c326f57bab64`, committed
  2026-12-21T05:40:58Z, contains no `Mac-Ultra-M2-portfolio.log`. Its complete
  tree contains only `Mac-Ultra-M2-elephant.log` for that Mac. The
  portfolio-path commit query over 2026-12-21T02:36:16Z–05:40:58Z returns zero
  commits. This is an archive observation, not a claim about unreported
  successful runs or fleet-wide behaviour.
- The latest archived portfolio sampler run is `Mac-Ultra-M2-portfolio.log` at
  archive revision `daf6b556a8765a3aecef5fc8d58ae0d5e71407c4`: GRQ 1.2.194 /
  `334dc505`, NEAT-AI 9.1.33. It loaded 27 seeds at 2026-12-17T22:23:38.564Z and
  failed at 2026-12-18 10:05:41 AEDT (2026-12-17T23:05:41Z). It predates the
  core optimisation and cannot verify it:

```text
[neat-ai] running version 9.1.33
[Neat] main loop stalled for 253834ms ... longestOperation=operation=seed-finalise generation=0 progress=9/28 neurons=13259 synapses=64181
[Neat] First generation wedged after 2460s ... activeOperation=operation=seed-finalise generation=0 progress=10/28 neurons=13259 synapses=64181
```

From an authorised log-archive checkout, retrieve a future published log with:

```bash
set -euo pipefail
archive_repo=$(timeout 20 gh repo view --json nameWithOwner --jq .nameWithOwner)
timeout 40 gh api "repos/${archive_repo}/contents/Mac-Ultra-M2-portfolio.log?ref=Develop" --jq .content | base64 -d
```

The external evidence must identify portfolio@Mac-Ultra-M2, sampler mode,
NEAT-AI 9.1.43 or later, the GRQ revision and run timestamps, completion of
seeding (for example entry into fitness), and the relevant stall diagnostics.
The GRQ deployment and sampler pipeline produces this evidence; this session has
no access to execute a run on that host.

## Reproduction

- **symptom** — generation-0 seed finalisation blocks heartbeats; later field
  evidence names `operation=seed-finalise` for individual creatures.
- **status** — `not-run` — reason: this verification run used already-fixed
  default-branch code and existing tests; it did not reproduce the old field
  stall or observe a new failing regression.
- **regression test** — `test/NEAT/SeedFinalisationYields.ts`, all four tests.

## Acceptance Criteria

These statuses distinguish delivery already on Develop from the documentation
change in this branch. No independent reviewer verdict is claimed.

- **met** — The seed finalisation batch yields between creatures through the
  run's `EvolutionWork` (`continueEvolution`) and stops when the run is
  abandoned. The same goes for `finaliseDeferredWarmupSeeds`. — evidence: #4293;
  `src/NEAT/Neat.ts:1606`; `test/NEAT/SeedFinalisationYields.ts`.
- **met** — Each creature reports its own operation, e.g.
  `seed-finalise progress=12/28`, so a breach names the real work. — evidence:
  #4293; the progress assertions in `test/NEAT/SeedFinalisationYields.ts`.
- **met** — Consider a cheap TypeScript pre-check that skips the WASM round trip
  when a creature has no exact-zero edge. Only if it keeps core as the single
  owner of the zero-edge rule. — evidence: decision above; existing core-owned
  bridge in `src/wasm/WasmCompactCreature.ts:529`. No duplicate rule was added.
- **met** — Regression test that would have caught this: `populatePopulation`
  with several imported creatures and an injected clock/yield asserts at least
  one yield between imported creatures and a distinct operation label for each.
  A second case abandons the run mid-batch and asserts that the remaining
  creatures are not processed. — evidence: the existing four tests in
  `test/NEAT/SeedFinalisationYields.ts` pass on 9.1.43.
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release that gets past generation-0 seeding with no stall attributed
  to seed finalisation. — reason: external: GRQ's deployment and sampler
  pipeline has not supplied a qualifying 9.1.43-or-later run in the checked
  archive window. The available 9.1.33 run fails this condition.

## Standards Review

Independent review was not run: the executor instruction says "Do not delegate."
Local review confirmed this diff changes only the verification record, leaves
production rules and tests intact, and makes no claim of field resolution.
Private archive links were replaced with revision identifiers and quoted
diagnostics, preserving the evidence without linking public readers to private
pages. No review provenance marker is claimed.

## Test Plan

- No tests were added, edited, removed or weakened.
- `timeout 900 deno test -A test/NEAT/SeedFinalisationYields.ts test/NEAT/SeedWarmupFinalisation.ts test/NEAT/PopulationSeedFinalisesExactZero.ts test/NEAT/EvolveAbandonedAfterFitness.ts test/wasm/FinaliseExactZero.ts test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts < /dev/null`
  passed: **46 passed, 0 failed**, including type checking. Existing coverage
  confirms the delivered implementation; no new red reproduction is claimed.
- The four seed-finalisation tests cover imported-creature yields and labels,
  stopping mid-batch, deferred completion/abandonment, and abandonment before
  fitness. The other suites cover warm-up lock behaviour, seeding before
  scoring, fitness-abandon preservation and core exact-zero semantics.
- `timeout 120 deno test -A test/docs/ArchiveDocsNoPrivateRepoSlugs.ts < /dev/null`
  passed: **1 passed, 0 failed** after rewording the private-archive references.
- Full `timeout 1800 ./quality.sh < /dev/null`, with the built scorer and
  trainer selected through `NEAT_AI_RUST_SCORER_BINARY_PATH` and
  `NEAT_AI_BACKPROP_LIB_PATH`, passed: **9,902 passed, 0 failed, 45 ignored**
  (10m13s). Formatting, linting, shell syntax, type checking and WASM bundle
  verification passed. Optional Discovery verification was automatically skipped
  because its native library was absent; the GPU smoke lane was not requested.
- Final record checks passed:
  `deno fmt --check docs/archive/pr-summaries/pr-summary-4283.md` and
  `git diff --check`.

Not checked: qualifying post-release field behaviour, independent
release-archive byte comparison, independent agent review, and optional native
Discovery/GPU verification. Remaining risk: individual synchronous finalisations
have not been verified on the specified loaded host with the optimised core.
