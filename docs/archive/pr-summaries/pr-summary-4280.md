## Summary

Recorded merged-fix provenance, 34 passing regressions and the remaining
production-evidence gap, with a verification runbook in
[the evidence record](../investigations/issue-4280-verification.md). Part of
#4280.

## Spec

### Intent and Rationale

- The fixes are merged. This documentation update replaces the stale acceptance
  summary with verified source/release evidence and an explicit missing log.
- Existing tests exposed no remaining defect, so production code and tests are
  preserved.

### Essential Design Decisions

- Preserve #4286, #4289, #4291 and #4336, including the linear share pass and
  recurrent-edge rule; preserve #4297's WebAssembly activation migration.
- A release tag or consumer pin cannot replace a complete runtime trace.
  Truncated logs and teardown records from other runs are inconclusive.
- Keep the external criterion missing and provide the production runner/archive
  runbook. No further time deferral is requested.
- Keep this dated, consumer-specific investigation in `docs/archive/`; live
  documentation remains self-contained for public readers.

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
  GRQ-7. The final archive recheck ends at `2026-12-21T19:42:17Z`: this is a
  two-host evidence search, not a fleet-wide success measurement.

## Evidence

- [Verification record](../investigations/issue-4280-verification.md): immutable
  source/release references, consumer pin, complete archive tree, paginated
  history, regression command and ready verification runbook.
- [v9.1.42](https://github.com/stSoftwareAU/NEAT-AI/releases/tag/v9.1.42)
  resolves directly to #4336's merge commit
  `c9d8195661f157e1a80feba2a0266abf241b3535`. Consumer
  `Develop@0650b257531b7869d6197c3c321506fc4b0ae713` pins 9.1.42.
- Archive `Develop@cc103c7a34e4e8f58e0f1f913be7193c06bf77cb` has neither
  accepted host's log; neither path has a post-fix commit. No qualifying
  discovery/teardown excerpt can be quoted from it.
- Documentation only; no visual surface or production behaviour changes.

## Reproduction

- **symptom** — discovery stops answering on a GPU-unavailable host and teardown
  reports `their results are lost` and `could not be stopped`.
- **status** — `not-run` — reason: no accepted host's production workload was
  available. Existing regressions were run on already-fixed Develop; no new
  red-to-green sequence was observed.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts::discovery Worker with native analysis unavailable answers by the analysis deadline plus grace when a focus neuron's squash/harmful compute outlasts it, and terminates cleanly (Issue #4280)`.

## Acceptance Criteria

Executor revalidation of delivered scope follows. Independent reviewer verdicts
are not claimed: this executor was expressly instructed, “Do not delegate.”

- **met** — Find what the worker is doing when it goes silent. At minimum, log
  entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence: #4286/#4289,
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts`,
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` (trace,
  deadline and error outcomes). The production cause remains inferred.
- **met** — A discovery past its analysis deadline always answers its request,
  with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence: #4286/#4289/#4291/#4336,
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts::analysisRaceBudgetMs`,
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts` and
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`. Local
  injected-clock bounds do not establish production timing.
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence: #4289,
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` (slow
  compute and unanswered-request control), passed in this run.
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reason: external: the existing
  production runner on GRQ-7 or the owner-accepted no-GPU GRQ-16 alternative,
  and its log uploader, must supply one complete fixed-release discovery and
  matching teardown/return interval. The runbook is in
  `docs/archive/investigations/issue-4280-verification.md`; the snapshot
  supplies none.
- **met** — Compute the shares in one reverse-topological pass (linear in
  synapses), with a defined rule for recurrent cycles. — evidence: #4336,
  `src/discovery/NeuronErrorImpactEstimator.ts::#computeShares` and
  `test/discovery/NeuronErrorImpactEstimator.ts` (self-loop, backward-edge and
  off-path backward-edge cases).
- **met** — Regression test: build `CreatureErrorImpactEstimator` on a deep
  layered creature (for example 20 layers, fan-in 6). Today it would effectively
  never finish. Also assert that shares on small acyclic creatures match the
  current implementation. — evidence: #4336,
  `test/discovery/NeuronErrorImpactEstimator.ts` (deep-layered and shared-path
  cases), passed in this run. Historical red reproduction is not re-claimed.
- **met** — Regression test: a fallback-path discovery on that creature **where
  a better squash exists**, so the candidate branch runs, answers by its
  deadline. — evidence: #4336,
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts::discovery Worker with native analysis unavailable finds a better squash on a deep layered creature, answers by the analysis deadline, and terminates cleanly (Issue #4280)`,
  passed in this run.

## Standards Review

Independent review was not dispatched because this executor's task prohibits
delegation. No independent review provenance marker or verdict is claimed.
Executor checks: documentation-only diff; no test removals, source changes, new
dependencies or staged hidden paths. Read `AGENTS.md`,
`docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`; the repository has no
`CODING-STANDARDS.md`.

## Test Plan

- No tests added, edited, removed or weakened; existing protection is preserved.
- The bounded Deno command in the evidence record passed:
  `ok | 34 passed | 0 failed`. Files:
  `test/discovery/NeuronErrorImpactEstimator.ts` (8),
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` (16),
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` (3),
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts` (7).
  Named paths were checked against tracked files.
- Covered: small-network shares, recurrent rules, deep-network candidates,
  load/compute/scoring/impact deadlines, asynchronous timeout settlement, clean
  termination and the lost-result control. These existing regressions are
  expected green on the already-fixed base.
- `test/docs/LiveDocsNoPrivateGrqReference.ts`: 14 passed after moving the dated
  investigation into the existing archive. The guard and its assertions are
  unchanged.
- `timeout 1080 ./quality.sh < /dev/null` timed out (exit 124) during the full
  test suite. Formatting, linting, bash checks, type-checking, native
  scorer/trainer builds and WebAssembly sync completed. The native builds
  consumed 5m47s and 1m57s; no aggregate test result was produced. The remaining
  Deno test process was stopped before another suite was started.
- The second full gate, with cached native builds and a 1,800-second cap,
  completed: `FAILED | 9901 passed (2 steps) | 1 failed | 45 ignored (18m44s)`.
  Its sole failure was the live-documentation guard above:
  `Live docs must not name private stSoftwareAU repos`. The record's initial
  placement under live documentation caused it; moving the historical
  investigation to the archive fixes it without changing the guard.
- The third full gate was interrupted for the worker's mandatory budget
  wind-down while running `test/methods/activations/EdgeCases.ts`. Its owned
  test process was stopped (exit 137); no final aggregate result or full-gate
  pass is claimed. The archived record and all test code were already
  checkpointed before wind-down.
- Native Discovery library verification was skipped because the library is not
  installed; the scorer/trainer builds and WebAssembly sync completed.

The budget notice below records the uncompleted final full verification; the
failed/interrupted outcomes above remain recorded.

<!-- vibe-quality-gate-skipped required="1080s" remaining="318s" -->

**Full quality gate skipped — not enough run budget.** The full gate is skipped:
it needs 1080s (gate assumed 15m plus 180s to fix, commit and push) and only
318s of run budget remain. The targeted checks (formatter, linter, type check
and the tests covering the change) were run instead; the worker runs the full
gate again before the PR is raised.

## Merge verification

CI and the worker's pre-PR verification have not been observed for this update.

Resume with sufficient budget:
`timeout --kill-after=10s 1800 ./quality.sh < /dev/null`. The 14-test
documentation guard already passes after the archive move; the remaining local
step is an uninterrupted full gate. The production evidence remains external and
missing, with its runbook in the archived investigation.

Not performed: a production run, a qualifying production teardown trace, native
Discovery library verification, independent reviewer delegation, or fleet-wide
outcome measurement.
