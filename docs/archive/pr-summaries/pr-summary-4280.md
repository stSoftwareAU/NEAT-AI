## Summary

Makes this issue's own regression test fail when the discovery worker never
answers. Until now it hung instead. With the original fault put back, the
deep-creature test in
`test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` printed
no failure and used a full core until it was killed at 240 s. It now fails after
90 s with "the discovery worker never answered its request".

This is a test-only change. The production fixes were merged earlier in #4286,
#4289, #4291, #4336 and #4370.

Part of #4280: the closing GRQ-7 log can only come from that production host.

## Spec

### Intent and Rationale

- The definition of done asks the test to assert that the request settles. A
  request that never settled reached no assertion, and that is the exact fault
  this issue reports.
- The bound follows the "hang bound, not a measurement" pattern already used in
  `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts`.

### Essential Design Decisions

- The timer runs in the test's own isolate, so a worker stuck in synchronous
  code cannot stop it firing.
- The bound is 90 s. That is far above the few seconds an answer takes here, and
  inside the 120 s per-test budget in `CONTRIBUTING.md`.
- The deadline-plus-grace assertion still uses the fixture's fake clock. Real
  time decides only whether the worker answered at all.
- The bound covers `discover` requests. Waiting for the worker to load is still
  unbounded.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@0d73f3dbb24d — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified, so I listed the commits through the GitHub API
  with full paths. Since the issue opened, `DataRecorderAnalysis.ts` and
  `DiscoverStructureAnalysis.ts` were changed only by #4280's own PRs, and
  `INTENT.md` has no commits. Classification: **partially superseded**. Criteria
  1 and 2 are already merged, and criterion 3 is strengthened here.
- Checked on 23 December: the consumer now pins 9.1.68, which contains every
  fix. Neither GRQ-7 nor GRQ-16 has pushed a log since 20 December. The archive
  receives only failed or degraded runs, so a clean run will not appear there.
- An automated retry comment on the issue says the previous run described a
  change to this test file without committing it. The gap fixed here was found
  independently, by restoring the fault and running the test.

## Evidence

No UI change. The deep-creature test with
`src/discovery/NeuronErrorImpactEstimator.ts` restored to the parent of #4336,
and with the current file:

| Test file      | Estimator    | Result                                         |
| -------------- | ------------ | ---------------------------------------------- |
| Before this PR | Before #4336 | No result; killed at 240 s                     |
| After this PR  | Before #4336 | `2 passed, 1 failed` at 90 s, naming the cause |
| After this PR  | Current      | `3 passed, 0 failed` in 2 s                    |

```text
error: Error: the discovery worker never answered its request within 90000 ms (Issue #4280)
```

## Reproduction

- **symptom** — on a GPU-off host the discovery worker goes silent mid-analysis
  and never answers its request.
- **status** — `verified` — the regression test was observed failing against the
  unfixed estimator and passing with the fix. Only that one production file was
  restored; the test and its fixture were the ones at the head.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Find what the worker is doing when it goes silent. At minimum, log
  entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts`,
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` and the
  controlled reproduction in
  `docs/archive/investigations/issue-4280-verification.md`, all merged earlier —
  reviewer: met
- **met** — A discovery past its analysis deadline always answers its request,
  with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`,
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorder.ts`,
  `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts`,
  `test/ErrorGuidedStructuralEvolution/FocusSelectionDeadline.ts`,
  `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts`, all merged
  earlier — reviewer: met
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` —
  reviewer: met
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  post-release verification. An operator on GRQ-7 must copy the host log of a
  production run on NEAT-AI 9.1.58 or later, following the "Verification
  runbook" in `docs/archive/investigations/issue-4280-verification.md`.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer
  checked `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`.
  Areas checked: timing APIs in tests, behaviour over implementation, timer and
  worker cleanup, environment mutation, DRY, Australian English and the NEAT vs
  NEAT-AI rule. It found no rule those files enforce by review only. Its
  optional notes on the bound's length (then 120 s) and the header wording were
  acted on; the unbounded worker-load wait was left as is.

## Test Plan

- Changed
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`: the
  two `discover` tests now send through one helper, `discoverReport`, which
  holds the hang bound. No assertion was removed or given a new expected value.
  The `response.error` check moved into the helper. The control test is
  unchanged.
- That file with five related #4280 test files (`NeuronAnalysisDeadline.ts`,
  `AwaitedCleanupPendingReads.ts`, `FocusSelectionDeadline.ts` and
  `NativeAnalysisDeadline.ts` in the same folder, and
  `test/discovery/NeuronErrorImpactEstimator.ts`): `ok | 39 passed | 0 failed`.
- `./quality.sh --lint-only` and `./quality.sh --check-only`: passed.
- The full `./quality.sh` test suite was not run. An earlier run on this issue
  was stopped by a 1,380 s limit before it finished, so CI has to cover it.

<!-- vibe-quality-gate-skipped reason="full test suite does not finish within the run budget; lint, type-check and the #4280 regression files passed" -->
