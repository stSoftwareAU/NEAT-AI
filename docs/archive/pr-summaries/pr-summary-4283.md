## Summary

Revalidated the delivered seed-finalisation fixes and recorded the remaining
field-evidence gap. This change updates documentation only. Part of #4283.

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
  Log history was checked separately in GRQ-logs.
- Graft's CLI returned no matching nodes, then `no graph`; repository reads were
  used instead. No reviewer agents were dispatched because this executor was
  explicitly instructed not to delegate. The assessments below are local
  verification, without independent-review provenance markers.

## Evidence

The source and test checks use Develop revision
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
  was published at 2026-12-21T02:36:16Z. Its
  [Publish run](https://github.com/stSoftwareAU/NEAT-AI/actions/runs/50715384460)
  completed successfully at 02:37:25Z for revision `2120fc1943cf`.

The available GRQ deployment evidence does not establish a fixed-release run:

- GRQ Develop revision `0650b257531b7869d6197c3c321506fc4b0ae713`, version
  1.2.202, pins `jsr:@stsoftware/neat-ai@9.1.42` in `deno.json`. The current
  GRQ-11 log reports that GRQ revision, then fails before Learn; it does not
  report a NEAT-AI runtime version.
- GRQ-logs snapshot `5553615b1b07f557ace556b88c6447ac10f62477`, committed
  2026-12-21T04:44:01Z, contains no `Mac-Ultra-M2-portfolio.log`. Its complete
  tree contains only the elephant/ATO log for that Mac. The portfolio-path
  commit query over 2026-12-21T02:36:00Z–04:44:01Z returns zero commits. This is
  an archive observation, not a claim about unreported successful runs or
  fleet-wide behaviour.
- The latest archived portfolio sampler run is
  [GRQ-logs revision daf6b556](https://github.com/stSoftwareAU/GRQ-logs/blob/daf6b556a8765a3aecef5fc8d58ae0d5e71407c4/Mac-Ultra-M2-portfolio.log):
  GRQ 1.2.194 / `334dc505`, NEAT-AI 9.1.33. It loaded 27 seeds at
  2026-12-17T22:23:38.564Z and failed at 2026-12-18 10:05:41 AEDT
  (2026-12-17T23:05:41Z). It predates the core optimisation and cannot verify
  it:

```text
[neat-ai] running version 9.1.33
[Neat] main loop stalled for 253834ms ... longestOperation=operation=seed-finalise generation=0 progress=9/28 neurons=13259 synapses=64181
[Neat] First generation wedged after 2460s ... activeOperation=operation=seed-finalise generation=0 progress=10/28 neurons=13259 synapses=64181
```

Agent-side retrieval for a future published log uses:

```bash
set -euo pipefail
timeout 40 gh api 'repos/stSoftwareAU/GRQ-logs/contents/Mac-Ultra-M2-portfolio.log?ref=Develop' --jq .content | base64 -d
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

## Test Plan

- No tests were added, edited, removed or weakened.
- `deno test -A test/NEAT/SeedFinalisationYields.ts test/NEAT/SeedWarmupFinalisation.ts test/NEAT/PopulationSeedFinalisesExactZero.ts test/NEAT/EvolveAbandonedAfterFitness.ts test/wasm/FinaliseExactZero.ts`
  passed: **22 passed, 0 failed**, including type checking. Existing coverage
  confirms the delivered implementation; no new red reproduction is claimed.
- The four seed-finalisation tests cover imported-creature yields and labels,
  stopping mid-batch, deferred completion/abandonment, and abandonment before
  fitness. The other suites cover warm-up lock behaviour, seeding before
  scoring, fitness-abandon preservation and core exact-zero semantics.
- `deno test -A test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts`
  passed: **24 passed, 0 failed**, including type checking.
- `deno fmt --check docs/archive/pr-summaries/pr-summary-4283.md` passed.
- Full `./quality.sh < /dev/null` failed at preflight with
  `Native rust_scorer is required (quality.sh default) but was not found.` The
  gate did not reach its formatting, linting or full-test stages.

Not checked: qualifying post-release field behaviour, independent
release-archive byte comparison, independent agent review, and the stages behind
the native scorer preflight. Remaining risk: individual synchronous
finalisations have not been verified on the specified loaded host with the
optimised core.
