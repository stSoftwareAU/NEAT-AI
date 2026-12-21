## Summary

Refreshed the seed-finalisation verification record against Develop and the
latest available downstream archive. The production fixes are already delivered;
fixed-release field verification remains external and missing. Added a retrieval
procedure that preserves archive revision provenance. Full quality validation
failed in an unchanged RL statistics test, recorded separately as #4350. Part of
#4283.

## Spec

### Intent and Rationale

- The implementation is already delivered by PR #4293 and the core pin in PR
  #4341. Existing passing tests confirm that work; this run adds no repair
  algorithm or speculative performance change.
- Closing evidence remains missing external verification: the checked archive
  does not contain the required sampler run on NEAT-AI 9.1.43 or later.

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
  byte-for-byte release-archive comparison was not repeated in this pass.
- [Release 9.1.43](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.43)
  was published at 2026-12-21T02:36:16Z.
- Built the gate's native prerequisites with `cargo build --locked --release`:
  scorer 1.1.123 at `0ddb450445790e5c6e300fd48f73367630160716` and trainer
  0.1.63 at `39ff513cf37cfa3699f8d68fb1a8a6c0e4a63fb9`. Installed them in the
  documented user-level Cargo locations. The scorer's CLI check passed;
  `scripts/check_native_backprop_train.ts` loaded ABI 1 and confirmed deadline
  capability v1.
- #4350:
  [evolveRL milestone statistics can report negative
  generationWallClockMs in the quality gate](https://github.com/stSoftwareAU/NEAT-AI/issues/4350)
  records the separate validation failure found on unchanged production code.

No local benchmark was repeated: timings on this shared Linux host cannot
establish the loaded-host closing criterion.

The available downstream deployment evidence does not establish a fixed-release
run:

- Downstream Develop revision `0650b257531b7869d6197c3c321506fc4b0ae713`,
  version 1.2.202, still pins `jsr:@stsoftware/neat-ai@9.1.42` in `deno.json`.
  This is manifest evidence, not an observation of portfolio's current deployed
  version.
- Archive snapshot `325c722a06e9670ed69692599ff35e621f42aba1`, committed
  2026-12-21T06:50:07Z, contains no `Mac-Ultra-M2-portfolio.log`. Its complete,
  untruncated tree has 15 files and only `Mac-Ultra-M2-elephant.log` for that
  Mac. The portfolio-path commit query over 2026-12-21T02:36:16Z–06:50:07Z
  returns zero commits. This is an archive observation, not a claim about
  unreported successful runs or fleet-wide behaviour.
- The elephant log, blob `40d3d9014d79268a597176086a5f29fa41a6c601`, identifies
  ATO mode and a 2026-12-20 13:46:16 AEDT start on lines 2–3, and user
  `elephant` on lines 39–40. It does not meet the portfolio sampler criterion.
- The latest archived portfolio sampler run is `Mac-Ultra-M2-portfolio.log` at
  archive revision `daf6b556a8765a3aecef5fc8d58ae0d5e71407c4`: GRQ 1.2.194 /
  `334dc505`, NEAT-AI 9.1.33, blob `f4e58193ddb9b8da1d55b3edd03e2d4edb0e028f`.
  It started on 2026-12-18 at 08:37:16 AEDT, loaded 27 seeds at
  2026-12-17T22:23:38.564Z and failed at 2026-12-18 10:05:41 AEDT
  (2026-12-17T23:05:41Z). It predates the core optimisation and cannot verify
  it. Relevant lines 389, 478–479 and 494:

```text
[neat-ai] running version 9.1.33
[Neat] main loop stalled for 253834ms (heartbeat every 1000ms) at generation 0; phase at last heartbeat: mutation, phase now: mutation; longestOperationMs=253741 longestOperation=operation=seed-finalise generation=0 progress=9/28 neurons=13259 synapses=64181; activeOperation=operation=seed-finalise generation=0 progress=9/28 neurons=13259 synapses=64181
[Neat] First generation wedged after 2460s (event loop blocked past the first-generation bound; watchdog killing the process) — first-generation-wedged lastHeartbeatAgeMs=146926 inFlightPhase=mutation heartbeatIntervalMS=1000 lastHeartbeatHeapUsedMB=775 heapLimitMB=20396 activeOperation=operation=seed-finalise generation=0 progress=10/28 neurons=13259 synapses=64181
Task failed with status 137 at 2026-12-18 10:05:41 AEDT [option=sampler]
```

From an authorised Linux log-archive checkout with `gh` and `timeout`, retrieve
a newly published log at an immutable snapshot without printing its contents:

```bash
set -euo pipefail
umask 077
archive_repo=$(timeout 20 gh repo view --json nameWithOwner --jq .nameWithOwner)
archive_rev=$(timeout 40 gh api "repos/${archive_repo}/commits/Develop" --jq .sha)
evidence_dir=$(timeout 20 mktemp -d "${TMPDIR:-/tmp}/seed-finalisation.XXXXXX")
printf '%s\n' "$archive_rev" > "$evidence_dir/archive-revision.txt"
timeout 40 gh api -H 'Accept: application/vnd.github.raw+json' \
  "repos/${archive_repo}/contents/Mac-Ultra-M2-portfolio.log?ref=${archive_rev}" \
  > "$evidence_dir/Mac-Ultra-M2-portfolio.log"
printf 'Evidence saved in %s\n' "$evidence_dir"
```

Raw-content retrieval was exercised against the historical revision above and
returned its 498-line log. Retrieval at the checked current snapshot returned
HTTP 404 (exit 1), not successful verification. If triage removed it, query the
path's commit history at the recorded snapshot and retrieve the applicable
earlier revision.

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
  owner of the zero-edge rule: `exactZero` also repairs non-finite values, so a
  bare `weight === 0` scan may not be equivalent. — evidence: decision above;
  existing core-owned bridge in `src/wasm/WasmCompactCreature.ts:529`. No
  duplicate rule was added.
- **met** — Regression test that would have caught this: `populatePopulation`
  with several imported creatures and an injected clock/yield asserts at least
  one yield between imported creatures and a distinct operation label for each.
  A second case abandons the run mid-batch and asserts that the remaining
  creatures are not processed. — evidence: the existing four tests in
  `test/NEAT/SeedFinalisationYields.ts` pass on 9.1.43.
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release that gets past generation-0 seeding with no stall attributed
  to seed finalisation. — reason: external: GRQ's deployment and sampler
  pipeline must publish this host's run on 9.1.43 or later. The checked archive
  through 2026-12-21T06:50:07Z contains no qualifying log; the available 9.1.33
  run fails this condition. The retrieval procedure is above.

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
  passed: **1 passed, 0 failed**.
- Full `timeout 900 ./quality.sh < /dev/null` failed at preflight:
  `Native rust_scorer is required (quality.sh default) but was not found.` The
  prerequisites were then built and installed as described above.
- The second full gate, with the default single worker on this 16 GiB host,
  exceeded 900 seconds (exit 124). Before the timeout it reported a failure in
  `bench/score_per_hour_harness_test.ts::score-per-hour harness: identical seeds produce identical score trajectories`.
  That case passed alone both normally and with the gate's native-scorer and
  preload settings: **1 passed, 0 failed, 8 filtered out** in each run. Its
  original assertion details were not printed before the timeout; no cause is
  claimed.
- Final full gate:
  `timeout 900 env DENO_JOBS=2 NEAT_AI_TEST_HEAP_MB=5120 ./quality.sh < /dev/null`
  completed with exit 1: **9,901 passed, 1 failed, 45 ignored** (14m24s).
  Formatting, lint, shell syntax, type checking and bundle verification passed.
  Optional native Discovery verification was automatically skipped because the
  library was absent; the GPU smoke lane was not requested. The sole failing
  test was
  `test/creature/EvolveRLStatistics_test.ts::EvolveRLStatistics: on — events at exactly 1, 2, 5, 10, 20, 50 over 50 generations`:

  ```text
  error: AssertionError
  at test/creature/EvolveRLStatistics_test.ts:200:5
  assert(event.generationWallClockMs >= 0);
  ```

- An isolated rerun of `test/creature/EvolveRLStatistics_test.ts` with the same
  native scorer and preload settings passed: **5 passed, 0 failed**. #4350
  records the observed negative-duration failure and the still-undiagnosed
  trigger. No source or assertions were changed to hide the failure.
- The three full-gate attempts are exhausted. No PR was opened over the failed
  gate; this commit preserves the verification record for the next pass.
- Final record checks passed:
  `deno fmt --check docs/archive/pr-summaries/pr-summary-4283.md` and
  `git diff --check`.

Not checked: qualifying post-release field behaviour, independent
release-archive byte comparison, independent agent review, and optional native
Discovery/GPU verification. Remaining risk: individual synchronous finalisations
have not been verified on the specified loaded host with the optimised core.
