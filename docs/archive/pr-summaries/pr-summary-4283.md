## Summary

Refreshed the seed-finalisation verification record through archive revision
`75d4fdca2e3dcf2092dd0518822b3d83df41ce4b` (21 December 2026, 20:16Z). All 84
retrieved sampler attempts fail during setup. The downstream default branch now
pins NEAT-AI 9.1.43, but the required completed host run remains external and
missing. Part of #4283.

## Spec

### Intent and Rationale

- Cooperative finalisation and the optimised core pin are already on Develop. No
  new seed-finalisation defect was demonstrated; this branch changes only the
  verification record.
- A setup failure cannot prove completed generation-0 seeding or acceptable
  per-creature latency.

### Essential Design Decisions

- Preserve the shared `finaliseCooperatively` boundary and `EvolutionWork`
  admission, cancellation and per-creature labels for immediate and deferred
  seeds.
- Keep exact-zero semantics in core. No TypeScript weight scan or alternative
  repair rule was introduced.
- The remaining external action belongs to the downstream host pipeline:
  complete Discovery dependency setup, execute the sampler as
  portfolio@Mac-Ultra-M2 on runtime NEAT-AI 9.1.43+, and archive evidence of
  completed generation-0 seeding without a seed-finalisation stall.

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
- Rechecked the omitted paths through GitHub. `src/NEAT/Neat.ts` history since
  issue creation contains PR #4287 (`4d968411`) and PR #4293 (`456a319d`); read
  both patches and merged PR records. The history queries for
  `src/wasm/WasmCompactCreature.ts`, `test/fixtures/LargeCreatureFixture.ts` and
  `INTENT.md` are empty. The untruncated Develop tree has no `INTENT.md`. The
  sampler log was checked in its separate archive.
- Develop remains `2120fc1943cf6aa9637c433a33aee0d375aba2c0`. Graft tools were
  not exposed; its CLI query returned no matching nodes. The executor explicitly
  prohibits delegation, so no independent reviewer provenance is claimed.

## Evidence

- [PR #4293](https://github.com/stSoftwareAU/NEAT-AI/pull/4293), merge
  `456a319d82a9cba8d61346708e89a640a6b0a1e5`, delivered both batches through
  `src/NEAT/Neat.ts:1606`. `src/NEAT/EvolutionWork.ts` checks abandonment around
  the yield; the admitted creature is labelled `seed-finalise` before core runs.
  `src/NEAT/NeatEvolution.ts:300` exits an abandoned deferred batch before
  fitness. PR #4287's single-repair guard remains intact.
- [PR #4341](https://github.com/stSoftwareAU/NEAT-AI/pull/4341), merge
  `2120fc1943cf6aa9637c433a33aee0d375aba2c0`, pins core
  `8650112bdbbf14ce028ecbcc3664d0043ac6fc14` in `deno.json` and
  `wasm_activation/pkg/neat_core_rev.txt`. GitHub comparison confirms that pin
  includes merged core
  [PR #1058](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1058).
  [Release 9.1.43](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.43)
  was published at 2026-12-21T02:36:16Z.

The untruncated archive tree at `75d4fdca2e3dcf2092dd0518822b3d83df41ce4b` has
30 entries. Retrieved all **84 distinct log blobs** returned by the
portfolio-path history query since that release, committed from
2026-12-21T10:23:28Z through 2026-12-21T20:16:06Z. Verified each response
against its Git blob hash. All 84 contain Discovery dependency authentication
failure and sampler exit 1; none contains `[neat-ai] running version`,
`[Learn] [seed]` or `seed-finalise`.

| Downstream revision identified in log      | Attempts | Manifest at that immutable revision               |
| ------------------------------------------ | -------: | ------------------------------------------------- |
| `0650b257531b7869d6197c3c321506fc4b0ae713` |       77 | Version 1.2.202; `jsr:@stsoftware/neat-ai@9.1.42` |
| `c76ec346849e880fdebed5fda992ab71bb34aeeb` |        7 | Version 1.2.203; `jsr:@stsoftware/neat-ai@9.1.43` |

The second revision is also the current downstream Develop head. The pin has
advanced; setup still prevents runtime verification. These are manifest and
log-header observations, not an explicit NEAT-AI runtime-version line.

Latest immutable log: `Mac-Ultra-M2-portfolio.log` at
`75d4fdca2e3dcf2092dd0518822b3d83df41ce4b`, 8,670 bytes, Git blob
`8a1e74c0421166083a26abc44230b5933f400302`. Selected lines:

```text
40: Host: Mac-Ultra-M2
41: User: portfolio
51: GRQ version: 1.2.203
52: GRQ commit: c76ec346 2026-12-21T19:31:11Z
62: Option: sampler
85:   failed to load source for dependency `neat-compact-f32`
88:   unable to update https://github.com/stSoftwareAU/NEAT-AI-core?tag=v0.47.2#c93d6edf
94:   revision c93d6edf2d4b7c55c2288d0377c4189940e7b231 not found
97:   failed to authenticate when downloading repository: ssh://git@github.com/stSoftwareAU/NEAT-AI-core
99:   * attempted ssh-agent authentication, but no usernames succeeded: `git`
105:   no authentication methods succeeded
106: runlib: cargo metadata could not resolve the dependency graph — the highest required Rust version cannot be read
107: [stage] FAIL: sampler exited 1
124: Task failed with status 1 at 2026-12-22 07:16:01 AEDT [option=sampler]
```

The observed blocker is Cargo's authentication failure during Discovery setup.
The nested revision-not-found message alone does not establish a missing
upstream revision. No host credentials or deployment settings were changed. This
is single-host archive evidence for portfolio@Mac-Ultra-M2 in the window above;
loaded-host seed-finalisation performance remains unmeasured.

From an authorised Linux archive checkout, retrieve a new immutable log without
printing its raw contents:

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

If triage removed the file, query its history at the recorded snapshot and
retrieve the applicable earlier revision. Require host/user, sampler mode, run
timestamps, downstream revision, explicit runtime NEAT-AI 9.1.43+, and completed
generation-0 seeding with no stall attributed to seed finalisation. Setup
failures cannot satisfy the criterion.

## Reproduction

- **symptom** — generation-0 seed finalisation blocks heartbeats; historical
  field logs identify `operation=seed-finalise` during individual creatures.
- **status** — `not-run` — reason: this pass exercised already-fixed Develop
  code; the historical loaded-host stall was not reproduced and the new logs
  stop during setup.
- **regression test** —
  `test/NEAT/SeedFinalisationYields.ts::populatePopulation yields between imported creatures and labels each one (Issue #4283)`
  and its existing abandonment and deferred-finalisation cases.

## Acceptance Criteria

These are local verification statuses for implementation already on Develop. The
executor prohibits delegation; no independent reviewer verdict is claimed.

- **met** — The seed finalisation batch yields between creatures through the
  run's `EvolutionWork` (`continueEvolution`) and stops when the run is
  abandoned. The same goes for `finaliseDeferredWarmupSeeds`. — evidence: PR
  #4293; `src/NEAT/Neat.ts:1606`; `test/NEAT/SeedFinalisationYields.ts`.
- **met** — Each creature reports its own operation, e.g.
  `seed-finalise progress=12/28`, so a breach names the real work. — evidence:
  PR #4293; per-creature progress assertions in
  `test/NEAT/SeedFinalisationYields.ts`.
- **met** — Consider a cheap TypeScript pre-check that skips the WASM round trip
  when a creature has no exact-zero edge. Only if it keeps core as the single
  owner of the zero-edge rule: `exactZero` also repairs non-finite values, so a
  bare `weight === 0` scan may not be equivalent. — evidence: decision above;
  `src/wasm/WasmCompactCreature.ts:529` delegates to core;
  `test/wasm/FinaliseExactZero.ts` covers f32 underflow and structural guards.
- **met** — Regression test that would have caught this: `populatePopulation`
  with several imported creatures and an injected clock/yield asserts at least
  one yield between imported creatures and a distinct operation label for each.
  A second case abandons the run mid-batch and asserts that the remaining
  creatures are not processed. — evidence: the first two tests in
  `test/NEAT/SeedFinalisationYields.ts`.
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release that gets past generation-0 seeding with no stall attributed
  to seed finalisation. — reason: external: the downstream host pipeline must
  complete Discovery dependency authentication/setup and archive a qualifying
  run on runtime NEAT-AI 9.1.43+. The pin is now present, but all 84 retrieved
  attempts stop before seeding; retrieval procedure above.

## Standards Review

Independent reviewers were not dispatched because the executor says “Do not
delegate”. No independent-review marker or verdict is claimed. Local review
checked scope, truthful evidence, Australian English, existing test protection
and core ownership. This documentation-only diff preserves production code and
test assertions.

## Test Plan

- No source or test changes; no assertions removed or weakened. Existing tests
  are expected green on the already-fixed base. No new red/green reproduction,
  business rule, caller, dependency or persisted format was introduced.
- The six requested suites passed with type checking: **42 passed, 0 failed**:

  ```bash
  timeout 600 deno test -A test/NEAT/SeedFinalisationYields.ts test/NEAT/SeedWarmupFinalisation.ts test/NEAT/PopulationSeedFinalisesExactZero.ts test/wasm/FinaliseExactZero.ts test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts < /dev/null
  ```

  Coverage: four yield/label/abandonment cases in
  `test/NEAT/SeedFinalisationYields.ts`; warm-up lock preservation/release in
  `test/NEAT/SeedWarmupFinalisation.ts`; finalisation before deduplication and
  scoring in `test/NEAT/PopulationSeedFinalisesExactZero.ts`; eleven core bridge
  cases in `test/wasm/FinaliseExactZero.ts`; twelve neuron UUID cases in
  `test/creature/NeuronUuidStability.ts`; twelve semantic-version cases in
  `test/creature/SemanticVersionStability.ts`.

## Merge verification

Full local quality validation, continuous integration and routine pull request
review have not yet been verified for this refreshed record.

Not performed: deployment, execution on the specified Mac, benchmarks,
independent agent review or loaded-host latency measurement. The closing host
evidence remains external and missing.
