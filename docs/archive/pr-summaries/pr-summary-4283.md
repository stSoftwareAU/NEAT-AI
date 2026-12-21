## Summary

Recorded new immutable archive evidence: 41 portfolio sampler attempts fail
during Discovery setup, before seed finalisation can run. None establishes the
required behaviour on NEAT-AI 9.1.43 or later. Preserve the delivered fixes and
the retrieval procedure; field verification remains missing — external. Part of
#4283.

## Spec

### Intent and Rationale

- PR #4293 delivered cooperative finalisation and its regression tests; PR #4341
  delivered the core optimisation. No remaining seed-finalisation defect was
  demonstrated, so this branch changes only the verification record.
- Passing local checks establish regression coverage, not performance on the
  specified loaded host. The closing log remains a separate criterion.

### Essential Design Decisions

- Preserve the shared `finaliseCooperatively` boundary for immediate and
  deferred seeds: check abandonment around yields, then report each admitted
  creature as `seed-finalise` before finalising it.
- Keep exact-zero repair in core. A TypeScript `weight === 0` shortcut would
  duplicate an incomplete rule: core also handles non-finite repair and weights
  that underflow to zero in f32.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@2120fc1943cf — since
  2026-12-15T09:06:53Z (issue opened) — 1 overlapping, 0 cited by an owner, 1
  delivered by this issue — INCOMPLETE: `Mac-Ultra-M2-portfolio.log` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked; `Neat.ts` is named without a directory and is not a file at the root
  of Develop, so it was not checked; `work.report` is named without a directory
  and is not a file at the root of Develop, so it was not checked.
  Classification: **partially superseded** — implementation delivered;
  fixed-release field evidence missing.
- Completed the omitted checks through `gh`: resolved `src/NEAT/Neat.ts` history
  contains #4287 (`4d968411`) and #4293 (`456a319d`). Neither
  `src/wasm/WasmCompactCreature.ts` nor `test/fixtures/LargeCreatureFixture.ts`
  changed since issue creation. The complete Develop tree contains no
  `INTENT.md`; its history query is empty. The log-path history was checked in
  the downstream archive separately.
- Graft tools were not exposed. No reviewer agents were dispatched because the
  executor instruction explicitly prohibited delegation. The assessments below
  are local verification, without independent-review provenance markers.

## Evidence

Production source and tests remain unchanged from checked Develop revision
`2120fc1943cf6aa9637c433a33aee0d375aba2c0` (NEAT-AI 9.1.43).

- [PR #4293](https://github.com/stSoftwareAU/NEAT-AI/pull/4293), merge
  `456a319d82a9cba8d61346708e89a640a6b0a1e5`: both batches share
  `src/NEAT/Neat.ts:1606`. Population construction stops before deduplication on
  abandonment; `src/NEAT/NeatEvolution.ts:300` checks the deferred batch before
  fitness. The scheduling and watchdog changes from
  [PR #4287](https://github.com/stSoftwareAU/NEAT-AI/pull/4287) remain intact.
- [PR #4341](https://github.com/stSoftwareAU/NEAT-AI/pull/4341) still pins core
  `8650112bdbbf14ce028ecbcc3664d0043ac6fc14`, which includes merged core
  [PR #1058](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1058). At that
  pin, `neat-core/src/prune_cleanup.rs` builds inward indexes outside the IF
  loops for both repair policies. GitHub's comparison reports the pin two
  commits ahead of the #1058 merge, with none behind.
- `wasm_activation/pkg/neat_core_rev.txt` matches the pin. All four bundle files
  pass the committed content manifest. GitHub's wasm64 release-asset digest
  matches `neatCore.assetSha256`:
  `7d32aa4ce9da2b599dfe912734dcca8ee03fed711e6ee19edd1b54b26f06e73f`. A fresh
  archive download was refused with `Forbidden`; byte-for-byte archive
  comparison remains unverified.
- [Release 9.1.43](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.43)
  was published at 2026-12-21T02:36:16Z.
- Built scorer 1.1.123 at `0ddb450445790e5c6e300fd48f73367630160716` and trainer
  0.1.63 at `39ff513cf37cfa3699f8d68fb1a8a6c0e4a63fb9` with
  `cargo build --locked --release`. The scorer CLI preflight passed; the trainer
  loaded ABI 1 and deadline capability v1. Discovery 0.74.383 at
  `f05f397e2cc7e81f4130a7b5fd2d1197be185109` was built through its `runlib.sh`;
  the final gate used its matching library and companion executable.

No benchmark was repeated. These checks make no fleet-wide performance claim.

The fresh deployment and archive checks do not establish a qualifying run:

- Downstream Develop `0650b257531b7869d6197c3c321506fc4b0ae713`, version
  1.2.202, still pins `jsr:@stsoftware/neat-ai@9.1.42`. This is manifest
  evidence, not an observation of the host's deployed version.
- Archive snapshot `26e1520b9319548be13e288749e42adc50ad25ca`, committed
  2026-12-21T15:02:57Z, has a complete, untruncated tree of 20 files. It now
  contains `Mac-Ultra-M2-portfolio.log`, blob
  `d5962c63240ab3e10f5cdc755507d960fdd9a915` (8,671 bytes).
- Retrieved every portfolio-path revision since the 9.1.43 release at that
  snapshot: **41 logs**, committed from 2026-12-21T10:23:28Z through
  2026-12-21T15:02:57Z. All 41 report a Discovery dependency authentication
  failure and sampler exit 1. None contains a NEAT-AI runtime-version line,
  `[Learn] [seed]`, or `seed-finalise`; these are setup failures, not successful
  seeding runs. The earliest revision is
  `fca5c5a8d76c06c5d72b1496f3595b2e0862ed96`.
- The latest log identifies GRQ 1.2.202 at `0650b257`, sampler mode and the
  Mac-Ultra-M2 host. Relevant excerpts (line numbers in the immutable blob):

```text
50: GRQ version: 1.2.202
51: GRQ commit: 0650b257 2026-12-20T02:17:41Z
61: Option: sampler
81: error: failed to get `neat-compact-f32` as a dependency of package `neat_ai_discovery v0.74.386 (/Volumes/GRQ-data/Portfolio/NEAT-AI-Discovery)`
96:   failed to authenticate when downloading repository: ssh://git@github.com/stSoftwareAU/NEAT-AI-core
106: [stage] FAIL: sampler exited 1
123: Task failed with status 1 at 2026-12-22 02:02:50 AEDT [option=sampler]
```

The deployment/sampler pipeline must advance the downstream pin and complete
Discovery setup before it can produce the closing evidence. An absence of
seed-finalisation stalls in a setup failure does not satisfy the criterion.

- The earlier archived portfolio sampler run at revision
  `daf6b556a8765a3aecef5fc8d58ae0d5e71407c4`, blob
  `f4e58193ddb9b8da1d55b3edd03e2d4edb0e028f`: GRQ 1.2.194 / `334dc505`, NEAT-AI
  9.1.33. It identifies portfolio@Mac-Ultra-M2, starts at 2026-12-18 08:37:16
  AEDT, and fails at 10:05:41 AEDT (2026-12-17T23:05:41Z). Fresh retrieval
  confirmed these relevant lines:

```text
[neat-ai] running version 9.1.33
[Neat] main loop stalled for 253834ms (heartbeat every 1000ms) at generation 0; phase at last heartbeat: mutation, phase now: mutation; longestOperationMs=253741 longestOperation=operation=seed-finalise generation=0 progress=9/28 neurons=13259 synapses=64181; activeOperation=operation=seed-finalise generation=0 progress=9/28 neurons=13259 synapses=64181
[Neat] First generation wedged after 2460s (event loop blocked past the first-generation bound; watchdog killing the process) — first-generation-wedged lastHeartbeatAgeMs=146926 inFlightPhase=mutation heartbeatIntervalMS=1000 lastHeartbeatHeapUsedMB=775 heapLimitMB=20396 activeOperation=operation=seed-finalise generation=0 progress=10/28 neurons=13259 synapses=64181
Task failed with status 137 at 2026-12-18 10:05:41 AEDT [option=sampler]
```

That earlier run predates the core optimisation and cannot verify its
fixed-release behaviour. From an authorised Linux log-archive checkout with `gh`
and `timeout`, retain a newly published log and its immutable revision without
printing its contents:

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

If triage removed the file, query that path's history at the recorded snapshot
and retrieve the applicable earlier revision. The qualifying evidence must
identify portfolio@Mac-Ultra-M2, sampler mode, NEAT-AI 9.1.43 or later, the GRQ
revision and run timestamps, completion of generation-0 seeding, and no stall
attributed to seed finalisation. The deployment and sampler pipeline produces
this evidence; this session cannot execute a run on that host.

## Reproduction

- **symptom** — generation-0 seed finalisation blocks heartbeats; later field
  logs identify `operation=seed-finalise` for individual creatures.
- **status** — `not-run` — reason: this verification pass used already-fixed
  Develop code and existing tests; it did not reproduce the old field stall or
  observe a new failing seed-finalisation regression.
- **regression test** — `test/NEAT/SeedFinalisationYields.ts`, all four tests.

## Acceptance Criteria

These statuses distinguish delivery already on Develop from this branch's
documentation change. No independent reviewer verdict is claimed.

- **met** — The seed finalisation batch yields between creatures through the
  run's `EvolutionWork` (`continueEvolution`) and stops when the run is
  abandoned. The same goes for `finaliseDeferredWarmupSeeds`. — evidence: #4293;
  `src/NEAT/Neat.ts:1606`; `test/NEAT/SeedFinalisationYields.ts`.
- **met** — Each creature reports its own operation, e.g.
  `seed-finalise progress=12/28`, so a breach names the real work. — evidence:
  #4293; progress assertions in `test/NEAT/SeedFinalisationYields.ts`.
- **met** — Consider a cheap TypeScript pre-check that skips the WASM round trip
  when a creature has no exact-zero edge. Only if it keeps core as the single
  owner of the zero-edge rule: `exactZero` also repairs non-finite values, so a
  bare `weight === 0` scan may not be equivalent. — evidence: decision above;
  existing core-owned bridge in `src/wasm/WasmCompactCreature.ts:529`. No
  TypeScript shortcut was introduced.
- **met** — Regression test that would have caught this: `populatePopulation`
  with several imported creatures and an injected clock/yield asserts at least
  one yield between imported creatures and a distinct operation label for each.
  A second case abandons the run mid-batch and asserts that the remaining
  creatures are not processed. — evidence: the existing four tests in
  `test/NEAT/SeedFinalisationYields.ts` pass on 9.1.43.
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release that gets past generation-0 seeding with no stall attributed
  to seed finalisation. — reason: external: the deployment and sampler pipeline
  must advance its 9.1.42 pin, recover Discovery setup, and publish this host's
  qualifying run on 9.1.43 or later. The 41 newly retrieved attempts through
  2026-12-21T15:02:57Z all fail before seeding. The retrieval procedure is
  above.

## Standards Review

Independent review was not run: the executor instruction says "Do not delegate."
Local review confirms this diff changes only the verification record, preserves
production rules and existing assertions, and makes no field-resolution claim.
No independent-review provenance marker is claimed.

## Test Plan

- No source or tests were added, edited, removed or weakened. The existing
  regression tests are expected to pass on the already-fixed base branch; no new
  red/green reproduction is claimed.
- The seven related suites passed: **46 passed, 0 failed**, including type
  checking:

  ```bash
  timeout 600 deno test -A test/NEAT/SeedFinalisationYields.ts test/NEAT/SeedWarmupFinalisation.ts test/NEAT/PopulationSeedFinalisesExactZero.ts test/NEAT/EvolveAbandonedAfterFitness.ts test/wasm/FinaliseExactZero.ts test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts < /dev/null
  ```

- The four seed-finalisation tests verify imported-creature yields and labels,
  mid-batch abandonment, deferred completion/abandonment, and stopping before
  fitness. Related suites cover warm-up lock behaviour, finalisation before
  scoring, fitness-abandon preservation, core exact-zero semantics and identity
  invariants.
- `test/creature/EvolveRLStatistics_test.ts` passed **5 tests** with the native
  scorer and gate preload. The negative-duration failure recorded in
  [#4350](https://github.com/stSoftwareAU/NEAT-AI/issues/4350), “evolveRL
  milestone statistics can report negative generationWallClockMs in the quality
  gate”, did not recur in either full run. Its cause remains undiagnosed;
  neither its implementation nor its non-negative-duration assertion changed.
- An initial full run failed three Discovery tests with an incomplete local
  installation. Installed the missing matching companion executable after
  observing `Discovery GPU executable missing; rebuild NEAT-AI-Discovery`.
  `test/ErrorGuidedStructuralEvolution/AnalyzeParallelGpuGuard.ts`,
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` and
  `test/architecture/DiscoveryTeardownLatch.ts` then passed together: **12
  passed, 0 failed, 3 ignored**. The isolated result was followed by the full
  gate below.
- Final
  `timeout 900 env DENO_JOBS=2 NEAT_AI_TEST_HEAP_MB=5120 ./quality.sh < /dev/null`
  passed with exit 0: **9,939 passed, 0 failed, 8 ignored** (11m1s). Formatting,
  lint, shell syntax, type checking, native prerequisites and bundle
  verification passed. Discovery was included; the opt-in GPU scorer lane was
  not requested. No subsequent source or test change invalidates this result.
- Final record checks passed: `deno fmt --check`, `git diff --check`, and
  `test/docs/ArchiveDocsNoPrivateRepoSlugs.ts` (**1 passed, 0 failed**).

## Merge verification

CI and routine PR review remain pending. The loaded-host field criterion is
external and missing, rather than merge verification alone.

Not checked: qualifying fixed-release host behaviour, release-archive byte
comparison, independent agent review, and the opt-in GPU scorer lane. Remaining
risk: per-creature synchronous finalisation is unverified on the specified
loaded host with the optimised core.
