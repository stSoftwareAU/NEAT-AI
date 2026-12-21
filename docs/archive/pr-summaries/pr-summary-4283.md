## Summary

Refreshed the verification record for the seed-finalisation fixes already on
Develop. Retrieved 57 immutable portfolio sampler logs through 17:00Z on 21
December 2026; every attempt fails during setup before seeding. The required
fixed-release host evidence remains external and missing. Part of #4283.

## Spec

### Intent and Rationale

- Cooperative finalisation and the core optimisation are already delivered. No
  new seed-finalisation defect was demonstrated; this branch changes only this
  record.
- Setup failures cannot establish completed seeding or acceptable host
  behaviour.

### Essential Design Decisions

- Preserve the shared `finaliseCooperatively` boundary for immediate and
  deferred seeds, including cancellation and per-creature labels.
- Keep exact-zero semantics in core. The existing bridge delegates to core; no
  TypeScript weight scan or alternative repair rule was introduced.
- Deployment/run requirement: the downstream deployment pipeline must select
  NEAT-AI 9.1.43 or later, complete Discovery setup, run the sampler as
  portfolio@Mac-Ultra-M2, and publish an immutable log showing completed
  generation-0 seeding without a seed-finalisation stall.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@2120fc1943cf — since
  2026-12-15T09:06:53Z (issue opened) — 1 overlapping, 0 cited by an owner, 1
  delivered by this issue — INCOMPLETE: `Mac-Ultra-M2-portfolio.log` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked; `Neat.ts` is named without a directory and is not a file at the root
  of Develop, so it was not checked; `work.report` is named without a directory
  and is not a file at the root of Develop, so it was not checked.
  Classification: **partially superseded** — implementation delivered;
  fixed-release host evidence missing.
- Rechecked the omitted paths through GitHub: `src/NEAT/Neat.ts` history since
  issue creation contains #4287 (`4d968411`) and #4293 (`456a319d`); read both
  commit patches and merged pull requests. Neither
  `src/wasm/WasmCompactCreature.ts` nor `test/fixtures/LargeCreatureFixture.ts`
  changed in that window. The untruncated Develop tree has no `INTENT.md`, and
  its history query is empty. The sampler log was checked in the archive.
- GitHub still reports Develop at `2120fc1943cf6aa9637c433a33aee0d375aba2c0`.
  The executor explicitly prohibits delegation, so no independent reviewer
  agents were dispatched and no reviewer provenance is claimed. Graft tools were
  absent; its CLI reported no graph.

## Evidence

- [Pull request #4293](https://github.com/stSoftwareAU/NEAT-AI/pull/4293), merge
  `456a319d82a9cba8d61346708e89a640a6b0a1e5`, delivered both batches through
  `src/NEAT/Neat.ts:1606`. `continueEvolution` checks abandonment around the
  yield; the next admitted creature is labelled `seed-finalise` before core
  runs. `src/NEAT/NeatEvolution.ts:300` stops an abandoned deferred batch before
  fitness. The #4287 single-repair change remains intact.
- [Pull request #4341](https://github.com/stSoftwareAU/NEAT-AI/pull/4341), merge
  `2120fc1943cf6aa9637c433a33aee0d375aba2c0`, pins core
  `8650112bdbbf14ce028ecbcc3664d0043ac6fc14`. GitHub comparison confirms the pin
  includes merged core
  [pull request #1058](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1058),
  which indexes inward synapses for IF repair.
  `wasm_activation/pkg/neat_core_rev.txt` matches.
  [Release 9.1.43](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.43)
  was published at 2026-12-21T02:36:16Z.
- Downstream Develop `0650b257531b7869d6197c3c321506fc4b0ae713` (version
  1.2.202) still declares `jsr:@stsoftware/neat-ai@9.1.42`. This is manifest
  evidence; the failed setup logs do not establish a deployed runtime version.

Archive snapshot `bf7b1aa67493553667e2954acf4d2020b97575d3`, committed
2026-12-21T17:01:28Z, has an untruncated tree of 29 entries. Retrieved every
portfolio-path revision since the 9.1.43 release at that snapshot: **57 distinct
logs**, committed from 2026-12-21T10:23:28Z through 2026-12-21T17:00:14Z. All
report Discovery dependency authentication failure and sampler exit 1. None
contains a NEAT-AI runtime-version line, `[Learn] [seed]`, or `seed-finalise`.

The latest path revision is `cc7c120f5d5fb5f39d77773f4941bf30eb30294a`;
`Mac-Ultra-M2-portfolio.log` is 8,654 bytes, blob
`9a17651ec3c317ece35d9621658370629389d60e`. The retrieved bytes match the Git
blob hash. Selected lines from that immutable log:

```text
40: Host: Mac-Ultra-M2
41: User: portfolio
50: GRQ version: 1.2.202
51: GRQ commit: 0650b257 2026-12-20T02:17:41Z
61: Option: sampler
96:   failed to authenticate when downloading repository: ssh://git@github.com/stSoftwareAU/NEAT-AI-core
106: [stage] FAIL: sampler exited 1
123: Task failed with status 1 at 2026-12-22 04:00:10 AEDT [option=sampler]
```

This is single-host archive evidence for portfolio@Mac-Ultra-M2 in the window
above, not fleet-wide performance evidence. No benchmark or deployment was
performed. The absence of seed-finalisation stalls in a setup failure is not a
passing result.

From an authorised Linux archive checkout, retrieve a newly published log at an
immutable revision without printing the raw contents:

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

If triage has removed the file, query that path's history at the recorded
snapshot and retrieve the applicable earlier revision. A qualifying log must
identify the host/user, sampler mode, runtime NEAT-AI 9.1.43+, run timestamps
and downstream revision, and demonstrate completed generation-0 seeding with no
stall attributed to seed finalisation.

## Reproduction

- **symptom** — generation-0 seed finalisation blocks heartbeats; field logs
  identify `operation=seed-finalise` during individual creatures.
- **status** — `not-run` — reason: this pass exercises the already-fixed Develop
  code. It did not reproduce the historical field stall or observe a new failing
  seed-finalisation regression.
- **regression test** — `test/NEAT/SeedFinalisationYields.ts`, its four existing
  cases for imported-creature yields/labels, mid-batch abandonment, deferred
  completion/abandonment, and abandonment before fitness.

## Acceptance Criteria

These are locally verified delivery statuses for code already on Develop; this
branch refreshes the record. No independent reviewer verdict is claimed.

- **met** — The seed finalisation batch yields between creatures through the
  run's `EvolutionWork` (`continueEvolution`) and stops when the run is
  abandoned. The same goes for `finaliseDeferredWarmupSeeds`. — evidence: #4293;
  `src/NEAT/Neat.ts:1606`; `test/NEAT/SeedFinalisationYields.ts`.
- **met** — Each creature reports its own operation, e.g.
  `seed-finalise progress=12/28`, so a breach names the real work. — evidence:
  #4293; per-creature progress assertions in
  `test/NEAT/SeedFinalisationYields.ts`.
- **met** — Consider a cheap TypeScript pre-check that skips the WASM round trip
  when a creature has no exact-zero edge. Only if it keeps core as the single
  owner of the zero-edge rule: `exactZero` also repairs non-finite values, so a
  bare `weight === 0` scan may not be equivalent. — evidence: decision above;
  `src/wasm/WasmCompactCreature.ts:529` retains core ownership. Existing
  `test/wasm/FinaliseExactZero.ts` covers f32 underflow and structural guards;
  no TypeScript shortcut was added.
- **met** — Regression test that would have caught this: `populatePopulation`
  with several imported creatures and an injected clock/yield asserts at least
  one yield between imported creatures and a distinct operation label for each.
  A second case abandons the run mid-batch and asserts that the remaining
  creatures are not processed. — evidence: the first two tests in
  `test/NEAT/SeedFinalisationYields.ts`.
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release that gets past generation-0 seeding with no stall attributed
  to seed finalisation. — reason: external: the downstream deployment/sampler
  pipeline must advance its 9.1.42 pin, complete Discovery setup and publish
  this host's qualifying run on 9.1.43+. All 57 retrieved attempts fail before
  seeding; retrieval procedure above.

## Standards Review

The executor instruction says “Do not delegate”, so independent reviewers were
not dispatched. No independent-review provenance marker is claimed. Local review
found this documentation-only diff preserves production rules and test
assertions, keeps exact-zero repair in core, and makes no issue-resolution or
loaded-host performance claim.

## Test Plan

- No source or tests were added, edited, removed or weakened. Existing tests are
  expected green on the already-fixed base; no new red/green reproduction is
  claimed. No new rule, caller, dependency or persisted format was added.
- The six requested regression suites passed with type checking: **42 passed, 0
  failed**. They cover imported-creature yields and labels, abandonment,
  deferred finalisation, warm-up locks, finalisation before scoring, core
  exact-zero semantics, neuron UUID (universally unique identifier) stability
  and semantic-version stability:

  ```bash
  timeout 600 deno test -A test/NEAT/SeedFinalisationYields.ts test/NEAT/SeedWarmupFinalisation.ts test/NEAT/PopulationSeedFinalisesExactZero.ts test/wasm/FinaliseExactZero.ts test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts < /dev/null
  ```

- The previous full gate failed with **9,901 passed, 1 failed, 45 ignored**:
  `checkpointWriteMs should be non-negative, got -705` at
  `test/config/CheckpointWriteTiming.ts:55`.
  [Issue #4357](https://github.com/stSoftwareAU/NEAT-AI/issues/4357),
  “Checkpoint telemetry reports negative checkpointWriteMs (-705) on unchanged
  Develop”, remains open. `src/creature/EvolveGenerationTail.ts:181` measures
  checkpoint time using two `Date.now()` readings. The failure is separate from
  seed finalisation; its previously passing isolated rerun did not make that
  full gate green. Neither code nor the duration assertion was changed.
- Fresh full gate:

  ```bash
  timeout -k 20 1500 env DENO_JOBS=2 NEAT_AI_TEST_HEAP_MB=5120 ./quality.sh < /dev/null
  ```

  **Passed, exit 0: 9,902 passed (2 steps), 0 failed, 45 ignored** (test phase
  5m12s). Formatting, lint, bash syntax, type checking, native scorer/trainer
  preflights and WebAssembly (WASM) sync passed. The gate built scorer 1.1.123
  and trainer 0.1.63; trainer ABI (application binary interface) 1 and deadline
  capability v1 passed. Discovery was unavailable and its optional verification
  was skipped; the opt-in GPU (graphics processing unit) scorer lane was not
  requested. This complete rerun passed; it does not diagnose or repair #4357.
- After refreshing this record, reran the six suites together with
  `test/docs/ArchiveDocsNoPrivateRepoSlugs.ts`: **43 passed, 0 failed**.
  `deno fmt --check` for this summary and `git diff --check` passed. No test
  assertions were removed; no duplicate rule implementations were introduced.

## Merge verification

Local full quality validation passed. Continuous integration and routine pull
request review are unverified. The fixed-release host criterion remains external
and missing.

Not performed: deployment, a run on the specified Mac, benchmarks, independent
agent review, optional Discovery execution or the opt-in GPU scorer lane.
Remaining risk: per-creature synchronous finalisation on the loaded host has not
been verified; #4357 remains open for the previously observed negative
checkpoint duration.
