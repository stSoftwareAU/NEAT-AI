## Summary

Refreshed the seed-finalisation verification record and independently reviewed
the issue criteria. The prior 91 retrieved sampler attempts and the retry log at
archive revision `1234f8821ee8d5ca367613a7d0e0a553477b038d` (21 December 2026,
21:29Z) fail during setup. The downstream default branch pins NEAT-AI 9.1.43,
but the required completed host run remains external and missing. Part of #4283.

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
- Keep exact-zero semantics in core. Omit the optional TypeScript pre-check: f32
  underflow, non-finite repair and structural guards make a bare `weight === 0`
  scan insufficient; duplicating those rules would introduce a second owner.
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
  not exposed; targeted file reads and searches were used. Independent Spec and
  Standards reviewers were dispatched for this retry; their verdicts appear
  below.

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
  was published at 2026-12-21T02:36:16Z. The owner's
  [latest technical comment](https://github.com/stSoftwareAU/NEAT-AI/issues/4283#issuecomment-7901135968)
  says the code fix is released and only fixed-release field evidence remains.
- In the prior pass, `./build.sh --verify-only` passed: the local content
  manifest, pinned revision and wasm64 memory model match. The WASM and glue
  bytes also match their constants in `src/wasm/WasmBundleSha256.ts`. The
  release API's wasm64 asset digest equals `neatCore.assetSha256`:
  `7d32aa4ce9da2b599dfe912734dcca8ee03fed711e6ee19edd1b54b26f06e73f`.
  Downloading the release asset through both `gh api` and `gh release download`
  failed with `Forbidden` from the release-asset host. Release-archive byte
  equivalence and native build provenance were not independently verified.

The untruncated archive tree at `40c8dfb0be9fa3c45baf5e970058ec29adbf602e` has
35 entries. Retrieved all **91 distinct log blobs** returned by the
portfolio-path history query since that release, committed from
2026-12-21T10:23:28Z through 2026-12-21T21:22:54Z. Verified each response
against its Git blob hash. All 91 contain Discovery dependency authentication
failure and sampler exit 1; none contains `[neat-ai] running version`,
`[Learn] [seed]` or `seed-finalise`.

| Downstream revision identified in log      | Attempts | Manifest at that immutable revision               |
| ------------------------------------------ | -------: | ------------------------------------------------- |
| `0650b257531b7869d6197c3c321506fc4b0ae713` |       77 | Version 1.2.202; `jsr:@stsoftware/neat-ai@9.1.42` |
| `c76ec346849e880fdebed5fda992ab71bb34aeeb` |       14 | Version 1.2.203; `jsr:@stsoftware/neat-ai@9.1.43` |

The second revision is also the current downstream Develop head. The pin has
advanced; setup still prevents runtime verification. These are manifest and
log-header observations, not an explicit NEAT-AI runtime-version line.

Earlier verification snapshot: `Mac-Ultra-M2-portfolio.log` at
`40c8dfb0be9fa3c45baf5e970058ec29adbf602e`, 8,676 bytes, Git blob
`e857df22cc7686d52a10496abdc7b63eae519f22`. Selected lines:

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
124: Task failed with status 1 at 2026-12-22 08:22:51 AEDT [option=sampler]
```

The retry independently retrieved `Mac-Ultra-M2-portfolio.log` at archive
revision `1234f8821ee8d5ca367613a7d0e0a553477b038d` (21 December 2026,
21:29:36Z): 8,657 bytes, Git blob `29db4c5c05a68e68a1ae02e8dba5db4ac7864d92`,
verified against its Git blob hash. This is one additional snapshot, separate
from the earlier 91-attempt history sweep. Selected lines:

```text
40: Host: Mac-Ultra-M2
41: User: portfolio
50: GRQ version: 1.2.203
51: GRQ commit: c76ec346 2026-12-21T19:31:11Z
61: Option: sampler
96:   failed to authenticate when downloading repository: ssh://git@github.com/stSoftwareAU/NEAT-AI-core
104:   no authentication methods succeeded
106: [stage] FAIL: sampler exited 1
123: Task failed with status 1 at 2026-12-22 08:29:32 AEDT [option=sampler]
```

It contains no `[neat-ai] running version`, `[Learn] [seed]` or `seed-finalise`
marker. It cannot establish completed seeding or runtime-version verification.

The observed blocker is Cargo's authentication failure during Discovery setup.
The nested revision-not-found message alone does not establish a missing
upstream revision. No host credentials or deployment settings were changed. This
is single-host archive evidence for portfolio@Mac-Ultra-M2 in the window above;
loaded-host seed-finalisation performance remains unmeasured.

From an authorised Linux archive checkout, retrieve a new immutable log without
printing its raw contents (the current NEAT-AI checkout is not that archive):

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

If triage removed the file, obtain its history at the recorded snapshot:

```bash
timeout 60 gh api --paginate \
  "repos/${archive_repo}/commits?sha=${archive_rev}&path=Mac-Ultra-M2-portfolio.log&per_page=100" \
  --jq '.[] | [.sha, .commit.committer.date] | @tsv' \
  > "$evidence_dir/log-history.tsv"
```

Retrieve the applicable earlier revision through the same contents endpoint,
using that history entry's SHA as `ref`. Require host/user, sampler mode, run
timestamps, downstream revision, explicit runtime NEAT-AI 9.1.43+, and evidence
that seeding completed and fitness or subsequent generation work began. Check
the corresponding run for seed-finalisation stalls. A setup failure or absence
of a stall line without completed seeding cannot satisfy the criterion.

## Reproduction

- **symptom** — generation-0 seed finalisation blocks heartbeats; historical
  field logs identify `operation=seed-finalise` during individual creatures.
- **status** — `not-run` — reason: the prior pass exercised already-fixed
  Develop code; the historical loaded-host stall was not reproduced and the new
  logs stop during setup.
- **regression test** —
  `test/NEAT/SeedFinalisationYields.ts::populatePopulation yields between imported creatures and labels each one (Issue #4283)`
  and its existing abandonment and deferred-finalisation cases.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

Independent Spec reviewer `/root/spec_review` checked the complete branch diff,
issue body and all 28 comments, and the cited source and tests. Criteria 1–4 are
met by implementation already on Develop; Closing remains missing. No comment
supplies a qualifying fixed-release host log. The retry snapshot above also
stops before seeding. The reviewer rechecked the updated retry diff and
confirmed these verdicts without narrowing any criterion.

- **met** — The seed finalisation batch yields between creatures through the
  run's `EvolutionWork` (`continueEvolution`) and stops when the run is
  abandoned. The same goes for `finaliseDeferredWarmupSeeds`. — evidence: PR
  #4293; `src/NEAT/Neat.ts:1606`; `test/NEAT/SeedFinalisationYields.ts` —
  reviewer: met
- **met** — Each creature reports its own operation, e.g.
  `seed-finalise progress=12/28`, so a breach names the real work. — evidence:
  PR #4293; per-creature progress assertions in
  `test/NEAT/SeedFinalisationYields.ts` — reviewer: met
- **met** — Consider a cheap TypeScript pre-check that skips the WASM round trip
  when a creature has no exact-zero edge. Only if it keeps core as the single
  owner of the zero-edge rule: `exactZero` also repairs non-finite values, so a
  bare `weight === 0` scan may not be equivalent. — evidence: decision above;
  `src/wasm/WasmCompactCreature.ts:529` delegates to core;
  `test/wasm/FinaliseExactZero.ts` covers f32 underflow and structural guards —
  reviewer: met
- **met** — Regression test that would have caught this: `populatePopulation`
  with several imported creatures and an injected clock/yield asserts at least
  one yield between imported creatures and a distinct operation label for each.
  A second case abandons the run mid-batch and asserts that the remaining
  creatures are not processed. — evidence: the first two tests in
  `test/NEAT/SeedFinalisationYields.ts` — reviewer: met
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release that gets past generation-0 seeding with no stall attributed
  to seed finalisation. — reviewer: missing — reason: external: the downstream
  host pipeline must complete Discovery dependency authentication/setup and
  archive a qualifying run on runtime NEAT-AI 9.1.43+. The pin is present, but
  the prior 91 attempts and the retry snapshot stop before seeding; retrieval
  procedure above.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

Independent Standards reviewer `/root/standards_review` checked the complete
branch diff against `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and
`docs/DOC_STYLE.md`; the repository has no `CODING-STANDARDS.md`. The reviewer
rechecked the updated retry diff, confirmed the finding below is fixed and
returned a final clean verdict for this documentation change.

- **violation** — `docs/DOC_STYLE.md` rule 4: remove obsolete claims — evidence:
  stale no-delegation and no-independent-review statements in this summary —
  reason: fixed in this diff by recording the actual reviews and distinguishing
  prior-pass test results.
- **clean** — Documentation-only scope, preserved core ownership and creature
  invariants, Australian English, archived placement and explicit test
  limitations.

## Test Plan

Results identified as prior-pass checks are retained from the earlier record.
The six suites, archive documentation checks and full quality-gate attempt were
rerun during this retry; the independent reviewers did not run tests.

- No source or test changes; no assertions removed or weakened. Existing tests
  are expected green on the already-fixed base. No new red/green reproduction,
  business rule, caller, dependency or persisted format was introduced.
- This retry: the six requested suites passed with type checking: **42 passed, 0
  failed**:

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

- This retry: archive documentation checks passed: **3 passed, 0 failed** across
  `test/docs/ArchiveDocsNoPrivateRepoSlugs.ts` and
  `test/docs/PrSummaryArchiveLayout.ts`. Formatting and `git diff --check`
  passed.
- Prior pass: `deno lint src test bench mod.ts` passed (2,152 files).
  `./quality.sh --check-only` passed. No dependency or lockfile edit was needed
  for this documentation change.
- This retry: full `timeout 1800 ./quality.sh < /dev/null` exited 1 at preflight
  with this cause:

  ```text
  Native rust_scorer is required (quality.sh default) but was not found.
  ```

  No full-suite result is claimed. Native prerequisites must be installed for
  the gate to execute the full suite.

## Merge verification

Continuous integration and routine pull request review remain pending. This
retry's full local quality gate stopped at native-scorer preflight, as recorded
above; the worker will rerun its quality gate after this summary update.

Not performed: deployment, execution on the specified Mac, benchmarks,
release-archive byte comparison, native build provenance reconstruction,
full-suite execution or Discovery/GPU validation. Loaded-host seed-finalisation
latency and the closing host evidence remain external and missing.
