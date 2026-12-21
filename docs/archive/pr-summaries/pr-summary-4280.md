## Summary

Recorded merged-fix provenance, 75 passing targeted checks, the pending-read
cleanup limitation and the remaining production-evidence gap, with a runbook in
[the evidence record](../investigations/issue-4280-verification.md). Part of
#4280.

## Spec

### Intent and Rationale

- The tracing, deadline and estimator changes are merged. This documentation
  update records their evidence, the remaining awaited-cleanup defect and the
  missing production log; implementation of the unconditional response guarantee
  is incomplete.
- The targeted regressions passed. A public `recordDirectory` probe reproduced
  the pending-read cleanup limitation. Production code and tests are preserved.

### Essential Design Decisions

- Preserve #4286, #4289, #4291 and #4336, including the linear share pass and
  recurrent-edge rule; preserve #4297's WebAssembly activation migration.
- A release tag or consumer pin cannot replace a complete runtime trace.
  Truncated logs and teardown records from other runs are inconclusive.
- Keep the external criterion missing and provide the production runner/archive
  runbook. No further time deferral is requested.
- Keep the unconditional response criterion partial: awaited cleanup can hold a
  timed-out request while focus-neuron record reads remain pending.
- Keep this dated investigation self-contained for public readers: retain source
  identifiers, omit private repository links and parameterise the archive
  identifier in the runbook.

### Undiscoverable Facts

- Initial worker record, verbatim: Intent revalidation: unverified — reviewed
  Develop@2120fc1943cf — since 2026-12-15T03:06:16Z (issue opened) — NOT
  verified: `DataRecorderAnalysis.ts` is named without a directory and is not a
  file at the root of Develop, so it was not checked;
  `DiscoverStructureAnalysis.ts` is named without a directory and is not a file
  at the root of Develop, so it was not checked; `GRQ-7-nigel.log` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked
- Classification: **partially superseded**. Fully qualified source histories,
  their five merge commits and pull requests were read through GitHub APIs;
  `INTENT.md` was absent. Log paths were checked in their owning archive.
- The owner's 16 December comment accepts no-GPU GRQ-16 as an alternative to
  GRQ-7. The final archive recheck ends at `2026-12-21T21:53:14Z`: this is a
  two-host evidence search, not a fleet-wide success measurement.

## Evidence

- [Verification record](../investigations/issue-4280-verification.md): immutable
  source/release references, consumer pin, complete archive tree, paginated
  history, regression command and ready verification runbook.
- [v9.1.42](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.42)
  resolves directly to #4336's merge commit
  `c9d8195661f157e1a80feba2a0266abf241b3535`. Consumer
  `Develop@c76ec346849e880fdebed5fda992ab71bb34aeeb` pins 9.1.43.
- Archive `Develop@8bc45e7cc69bc4cced89b6a1bcc50f35d78e56b1` has neither
  accepted host's log; neither path has a post-fix commit. No qualifying
  discovery/teardown excerpt can be quoted from it.
- Documentation only; no visual surface or production behaviour changes.

## Reproduction

- **symptom** — discovery stops answering on a GPU-unavailable host and teardown
  reports `their results are lost` and `could not be stopped`.
- **status** — `partial` — reason: an injected public `recordDirectory` probe
  reproduced a request remaining pending after the analysis deadline and cleanup
  entry with `NEAT_DISCOVERY_AWAIT_CLEANUP=1`. Releasing the focus-neuron reads
  allowed it to return `analysisOutcome="stalled"`. No accepted host's
  production workload was available, and no new red-to-green fix is claimed. The
  probe and source evidence are recorded in the verification record.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts::discovery Worker with native analysis unavailable answers by the analysis deadline plus grace when a focus neuron's squash/harmful compute outlasts it, and terminates cleanly (Issue #4280)`.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Find what the worker is doing when it goes silent. At minimum, log
  entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence: #4286/#4289,
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts`,
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` (trace,
  deadline and error outcomes) — reviewer: met. The production cause remains
  inferred.
- **partial** — A discovery past its analysis deadline always answers its
  request, with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence: #4286/#4289/#4291/#4336,
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts::analysisRaceBudgetMs`,
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts` and
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` and the public
  `recordDirectory` probe in the verification record — reviewer: partial —
  reason: `NEAT_DISCOVERY_AWAIT_CLEANUP=1` makes `DataRecorder.runCleanup` await
  `DiscoverStructureBase.cleanUp`, which drains `pendingDataOperations` without
  a bound. Pending focus-neuron reads can therefore hold the request after its
  analysis deadline; this remaining case is open.
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence: #4289,
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` (slow
  compute and unanswered-request control), passed in this run — reviewer: met.
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  the existing production runner on GRQ-7 or the owner-accepted no-GPU GRQ-16
  alternative, and its log uploader, must supply one complete fixed-release
  discovery and matching teardown/return interval. The runbook is in
  `docs/archive/investigations/issue-4280-verification.md`; the snapshot
  supplies none.
- **met** — Compute the shares in one reverse-topological pass (linear in
  synapses), with a defined rule for recurrent cycles. — evidence: #4336,
  `src/discovery/NeuronErrorImpactEstimator.ts::#computeShares` and
  `test/discovery/NeuronErrorImpactEstimator.ts` (self-loop, backward-edge and
  off-path backward-edge cases) — reviewer: met.
- **met** — Regression test: build `CreatureErrorImpactEstimator` on a deep
  layered creature (for example 20 layers, fan-in 6). Today it would effectively
  never finish. Also assert that shares on small acyclic creatures match the
  current implementation. — evidence: #4336,
  `test/discovery/NeuronErrorImpactEstimator.ts` (deep-layered and shared-path
  cases), passed in this run — reviewer: met. Historical red reproduction is not
  re-claimed.
- **met** — Regression test: a fallback-path discovery on that creature **where
  a better squash exists**, so the candidate branch runs, answers by its
  deadline. — evidence: #4336,
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts::discovery Worker with native analysis unavailable finds a better squash on a deep layered creature, answers by the analysis deadline, and terminates cleanly (Issue #4280)`,
  passed in this run — reviewer: met.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — `docs/DOC_STYLE.md` rule 4: claims must match the
  implementation — evidence: the unconditional deadline entry above and the
  verification record's former delivery claim — reason: fixed in this diff by
  marking the guarantee partial and documenting the pending-read cleanup
  limitation.
- **clean** — Independent standards reviewer checked the documentation scope,
  evidence provenance, private-reference guards, formatting, Australian English,
  terminology and preservation of tests, dependencies and identity/version
  invariants. The repository has no `CODING-STANDARDS.md`; the reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`.

## Test Plan

- No tests added, edited, removed or weakened; existing protection is preserved.
- The bounded Deno command in the evidence record passed:
  `ok | 75 passed | 0 failed`. The four issue-specific files contribute 34
  tests; documentation/formatting checks contribute 17, and the two identity and
  version invariant files contribute 24. Named paths were checked against
  tracked files:
  - `test/discovery/NeuronErrorImpactEstimator.ts`
  - `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`
  - `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  - `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts`
  - `test/docs/LiveDocsNoPrivateGrqReference.ts`
  - `test/docs/ArchiveDocsNoPrivateRepoSlugs.ts`
  - `test/scripts/FormatConsistency.ts`
  - `test/creature/NeuronUuidStability.ts`
  - `test/creature/SemanticVersionStability.ts`
- Covered: literal small-network shares, recurrent rules, deep-network
  candidates, load/compute/scoring/impact deadlines, asynchronous timeout
  settlement, clean termination and the lost-result control. These existing
  regressions are expected green on the already-fixed base.
- Full gate: `timeout --kill-after=10s 1800 ./quality.sh < /dev/null` passed,
  exit 0: `ok | 9902 passed (2 steps) | 0 failed | 45 ignored (18m44s)`.
  Formatting, linting, bash checks, type-checking, native scorer/trainer builds
  and WebAssembly sync completed.
- The first gate returned `9900 passed (2 steps) | 2 failed | 45 ignored`: the
  archive guard rejected private repository references, and a record edit after
  the formatter caused the formatting check to fail. Both were fixed in the
  documentation without changing either guard; the full rerun passed.
- Native Discovery library verification was skipped because the library is
  absent. Its availability is not claimed as verified.

## Merge verification

The worker's pre-PR verifier identified an unsupported claim about awaited
cleanup. A local public-entry probe confirmed it; this documentation update
records it as partial. Independent spec and standards reviewers were dispatched
for this correction. The next worker quality gate and pre-PR verification have
not been observed.

Not performed: a production run, a qualifying production teardown trace, native
Discovery library verification, a fix for pending-read awaited cleanup, or
fleet-wide outcome measurement.
