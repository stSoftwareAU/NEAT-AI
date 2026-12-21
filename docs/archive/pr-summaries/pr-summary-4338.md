## Summary

Added public refit contract coverage, clarified the API guarantees, and marked
the migration pending in the ledger. A fresh attempt to import the published
core WASM bundle failed with HTTP 403, leaving the production TypeScript path
unchanged. The separate prepared core extension also remains unpublished while
[stSoftwareAU/VibeCoder#5999](https://github.com/stSoftwareAU/VibeCoder/issues/5999)
is open. Part of #4338.

## Spec

### Intent and Rationale

- Core already owns the agreed frozen-structure rule and bias/weight refit
  through PR #1064. The remaining migration needs to preserve NEAT-AI's numeric
  load ceiling before changing production callers.
- The new TypeScript tests characterise existing behaviour through the public
  barrel: target validation with empty/rejected lists, metadata retention and
  independent candidates. They use the committed golden metadata fixture.

### Essential Design Decisions

- The prepared core JSON ABI accepts optional positive, finite `maxMagnitude`.
  Oversized values return `MAGNITUDE_EXCEEDED`; they are not clamped. Explicit
  null is malformed. Omission retains native callers' existing f32-finite
  contract. Target errors still precede candidate-value errors.
- Keep the existing TypeScript implementation until a published core bundle can
  be vendored. The father's `requirePresent: false` behaviour and PR #4341's
  SubNeuron safeguards remain in place.
- Core's optional `maxMagnitude` extension is prepared but unpublished. The
  executor's retry assessment found that a thin wrapper could instead retain
  generic host numeric admission policy while core owns frozen-target lookup and
  replacement; the absent extension alone is not a conclusive blocker.
- The completion retry dispatched an executor and separate independent Spec and
  Standards reviewers. Their input restrictions and verdicts appear below.

### Undiscoverable Facts

- Worker record: Intent revalidation: unverified — reviewed Develop@2120fc1943cf
  — since 2026-12-20T07:17:12Z (issue opened) — NOT verified: `FrozenRefit.ts`
  is named without a directory and is not a file at the root of Develop, so it
  was not checked; `FrozenStructure.ts` is named without a directory and is not
  a file at the root of Develop, so it was not checked; `frozen_topology.rs` is
  named without a directory and is not a file at the root of Develop, so it was
  not checked; `neat-core/src/frozen_topology.rs` is not a file at that path on
  Develop and no commit since the issue was opened touched it, so it was not
  checked; `wasm_exports.rs` is named without a directory and is not a file at
  the root of Develop, so it was not checked.
- Classification: **partially superseded**. Core PR #1064 delivered the native
  rule, exports and contract tests. API history queries for the actual
  TypeScript paths and `INTENT.md` found no later contradictory changes;
  `INTENT.md` is absent. NEAT-AI PR #4341 and its merge commit
  `2120fc1943cf6aa9637c433a33aee0d375aba2c0` were inspected and preserved.
- Published release `wasm-bundle-c5e5f764c23648a560970ab51f1a3f90001d0528`
  contains the wasm64 bundle, but
  `build.sh --rev c5e5f764c23648a560970ab51f1a3f90001d0528` failed with exit 3:
  the proxy refused the release-asset host with HTTP 403. The GitHub API asset
  download encountered the same denial.
- Core work is committed locally on `fix/4338-bounded-frozen-refit`, at
  `7ddcefa59ed8c3a313e77d6b7bdbe99dc9f23aed` and
  `cba93e87d5fe718c9675c6bd00894a38e4d97a25`. Push was refused by
  `[PRE_PUSH_BLOCKED]`: the hook tried to reproduce NEAT-AI's
  `discovery-gpu-off.yml` cargo commands in the core checkout, where that
  workflow is absent. Open VibeCoder #5999 owns this exact defect. No bypass or
  cross-repository PR declaration was attempted after the refusal.

## Evidence

- Backend/API tests and documentation only; no visual surface changed.
- NEAT-AI's full `./quality.sh < /dev/null` passed: **9,904 passed (2 steps), 0
  failed, 45 ignored**. Native scorer and backpropagation builds succeeded.
  Optional Discovery-library verification was skipped because the library and
  its sibling checkout were unavailable. The completion retry re-ran the same
  command: **exit 0, 9,904 passed (2 steps), 0 failed, 45 ignored**, with the
  same Discovery verification skip.
- The prepared core branch's full `./quality.sh < /dev/null` passed after the
  explicit-null fix. Its frozen-structure suite passed all 19 tests. The native
  contract coverage from
  [core PR #1064](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1064)
  includes frozen bias, inward/outward connections and optional presence.
- Issue provenance checked: #4338 — Call neat-core's frozen-topology check and
  refit through WASM; delete FrozenStructure.ts and FrozenRefit.ts.
- Blocker checked: stSoftwareAU/VibeCoder#5999 — Pre-push hook reuses the
  claiming repository's cargo checks for dependency pushes (open).
- Completion retry: core Develop is `8801efd41f292b321fde7250b9ba8def17ef388a`
  with a published WASM release.
  `./build.sh --rev 8801efd41f292b321fde7250b9ba8def17ef388a < /dev/null`
  returned **exit 3**, HTTP **403 Forbidden**, and
  `BUILD_STATUS=upstream-unresolved`. The script preserved the pin and bundle.
  The executor made no production or test changes.
- The prepared core commits still return HTTP 422, “No commit found”, through
  GitHub's commit API; the prepared tip's release returns HTTP 404. No push was
  attempted during the retry.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

The independent Spec reviewer saw only the diff from
`2120fc1943cf6aa9637c433a33aee0d375aba2c0` and the issue body. For the last two
entries, `missing` means missing independent verification in those inputs, not
evidence that the upstream tests are absent or the quality gate failed.

- **missing** — No frozen-topology comparison or refit logic remains in
  TypeScript; `FrozenStructure.ts` and `FrozenRefit.ts` are thin WASM wrappers
  or gone. — reviewer: missing — reason: no production, loader, caller or bundle
  migration appears in the diff; the executor reports that the fresh supported
  bundle import failed with HTTP 403, so the cutover remains outstanding.
- **missing** — Core's tests cover the agreed contract, including bias. —
  evidence: the earlier checkpoint reports core PR #1064 and a successful native
  suite — reviewer: missing — reason: no core tests are supplied in the allowed
  review inputs, so the reviewer could not independently establish that claim.
- **missing** — `./quality.sh` passes. — evidence: the earlier checkpoint
  reports 9,904 passed, 0 failed, 45 ignored — reviewer: missing — reason: the
  restricted review inputs contain the author's report rather than independently
  observable execution evidence; actual gate status is unverified by this
  reviewer.

The reviewer identified no clearly unrelated changes; the characterisation tests
and API guarantees are preparatory work for the requested migration.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — Limited observation: the added tests assert returned values,
  validation errors, metadata preservation and candidate/source independence;
  they do not inspect implementation internals.

The independent Standards reviewer received the diff and the named path
`CODING-STANDARDS.md`, which the reviewer confirmed is absent from this
checkout. No substitute document was used. No violations were supported by the
available inputs; repository standards compliance could not be established. The
reviewer ran no tests and did not treat the author's validation reports as
independent evidence.

## Test Plan

- Updated `test/transfer/FrozenRefit.ts` to import the public API and added
  `empty and rejected value lists still validate the target` and
  `candidates retain metadata and are independent of each other and the source`.
  These are characterisation tests, green against unchanged base production
  code. No existing assertion was removed or weakened.
- `deno check test/transfer/FrozenRefit.ts` passed. The full gate also passed
  formatting, lint and repository-wide type checks.
- `deno test --allow-read --allow-env --allow-ffi test/transfer/FrozenRefit.ts test/mutate/FrozenStructuralMutation.ts test/breed/FrozenCrossover.ts`
  passed: **26 passed, 0 failed**. Existing mutation and crossover coverage
  remains active, including frozen SubNeuron refusal and unchanged parents. The
  executor re-ran this command during the completion retry with `< /dev/null`:
  **26 passed, 0 failed**.
- `scripts/parity-gate.sh --skip-sync < /dev/null` passed: five policy tests and
  eight parity/cost tests. This checks the existing pin; it does not verify the
  outstanding WASM cutover.
- Core magnitude-ceiling tests were observed failing before implementation and
  passing afterwards for bias and weight refits. A separate explicit-null
  regression was observed failing before its deserialiser fix and passing
  afterwards. Native `refit_frozen` and the JSON ABI share the core value-check
  helper; omitting the ceiling still permits the previously supported values.

## Merge verification

CI is unverified. Independent reviews are recorded above, including their
evidence limitations. The prepared core branch is not pushed or released, the
published bundle download is inaccessible, and the migration is not ready to
merge.

## Remaining work

- [x] Revalidate intent and preserve the newer SubNeuron safeguards.
- [x] Prepare and test core's optional host magnitude ceiling.
- [x] Preserve public refit contracts with behavioural coverage and API docs.
- [ ] Restore access to the published WASM asset, then consume the selected
      bundle through `build.sh` with revision, checksum, generated files and
      fingerprint committed together. If the optional core magnitude extension
      is selected, publish it after the pre-push defect is fixed.
- [ ] Add loader bindings and thin adapters; replace TypeScript comparison,
      target lookup and value replacement; verify response failures and
      metadata.
- [ ] Run the integration and parity gates against the migrated WASM path.

The prepared optional core extension depends on stSoftwareAU/VibeCoder#5999.

Not run: migrated-bundle tests, Discovery-library verification, and core's
opt-in downstream-consumer compilation. CI is unverified.
