## Summary

Adds a "Controlled reproduction (23 December 2026)" section to
`docs/archive/investigations/issue-4280-verification.md`. The issue comments
named an exponential walk in `src/discovery/NeuronErrorImpactEstimator.ts` as
the likely cause, but marked it "inferred, not proven". A real GPU-off
`evolveDir` with the real NEAT-AI-Discovery library now shows it:

- 9.1.24 loses its discovery with the log lines quoted in the issue.
- 9.1.24 with only that file taken from 9.1.68 completes 2 of 2.
- 9.1.68 completes 3 of 3 with a clean teardown.

It also fixes this issue's own regression test, which failed on any machine with
the Discovery library installed. Native ranking chose `output-0` as the focus
neuron, but the test asserts on `hidden-a`. The worker fixture now refuses
native ranking as well as native analysis.

No production code changes. The code criteria were delivered by merged PRs
#4286, #4289, #4291, #4336 and #4370.

Part of #4280: the closing GRQ-7 log can only come from that production host.

## Spec

### Intent and Rationale

- Earlier runs tested the fix with injected native responses and clocks. No run
  had reproduced the fault, or exercised the fix, through a real `evolveDir`,
  worker and native library.
- Swapping one file into the failing release separates #4336's estimator change
  from everything else that changed between 9.1.24 and 9.1.68.

### Essential Design Decisions

- The container run is recorded as supporting evidence. It is not counted as the
  closing criterion, which names a GRQ-7 log.
- The fixture's `rankFocusNeurons` returns `null`, as the real one in
  `RustDiscoveryOperations.ts` does with no library loaded.
- No new test was added. `FallbackAnalysisWorkerDeadline.ts` and
  `test/discovery/NeuronErrorImpactEstimator.ts` already guard this fault, and
  the end-to-end probe takes minutes.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@5e92aad0496c — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified, so I listed the commits through the GitHub API
  with full paths. Since the issue opened, `DataRecorderAnalysis.ts` and
  `DiscoverStructureAnalysis.ts` were changed only by #4280's own PRs, and
  `INTENT.md` has no commits. #4385 changed `DataRecorder.ts`, but not the
  analysis deadline. Classification: **partially superseded**. Criteria 1–3 are
  merged and only the external evidence remains.
- Checked at 23:55 UTC on 22 December: the consumer pins 9.1.67. The log archive
  (`a35b9d31`) holds logs from GRQ-3, GRQ-11 and Mac-Ultra-M2, none with a
  discovery line. It has had no GRQ-7 or GRQ-16 push since 20 December. It only
  receives failed or degraded runs, so a clean run would not appear there.

## Evidence

No UI change. Results of the same probe (2,901 neurons, 16,900 synapses,
`NEAT_AI_DISCOVERY_GPU=off`), one run per tree:

| Source tree                           | Discoveries completed | Analyses entered / exited | `results are lost` | `could not be stopped` |
| ------------------------------------- | --------------------: | ------------------------: | -----------------: | ---------------------: |
| 9.1.24                                |                0 of 1 |                     4 / 1 |                  1 |                      1 |
| 9.1.24 with the 9.1.68 estimator file |                2 of 2 |                 146 / 146 |                  0 |                      0 |
| 9.1.68                                |                3 of 3 |                 224 / 224 |                  0 |                      0 |

```mermaid
flowchart LR
    S[Better squash found] --> E[Build impact estimator]
    E -->|9.1.24| W[Walk every path<br/>6^28 paths]
    W --> H[Worker thread blocked<br/>no timer, no answer]
    H --> L[results are lost<br/>could not be stopped]
    E -->|since #4336| P[One reverse pass]
    P --> A[Analysis exits<br/>worker answers]
```

## Reproduction

- **symptom** — on a GPU-off host the discovery worker goes silent mid-analysis
  and never answers. Teardown logs "their results are lost" and "could not be
  stopped".
- **status** — `verified` — the end-to-end probe was observed failing on the
  unfixed 9.1.24 source, and passing both with the #4336 estimator file swapped
  in and on 9.1.68. The probe is a scratch script and is not committed. The
  committed regression test below was run here only against the fixed production
  code. The separate fixture fault was also seen red then green (see Test Plan).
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
  `docs/archive/investigations/issue-4280-verification.md` — reviewer: met
- **met** — A discovery past its analysis deadline always answers its request,
  with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`,
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorder.ts`,
  `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts`,
  `test/ErrorGuidedStructuralEvolution/FocusSelectionDeadline.ts`,
  `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts` — reviewer:
  met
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
  runbook" in `docs/archive/investigations/issue-4280-verification.md`. A clean
  run is never pushed to the archive.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — `docs/DOC_STYLE.md` rule 4: the draft summary said this PR
  changes documentation only, and left out the fixture change — evidence:
  `docs/archive/pr-summaries/pr-summary-4280.md:13` — reason: fixed in this diff
- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer
  checked `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`.
  Areas checked: the stub against the real function's contract, the test's
  remaining protection, figures and quoted messages against the code, no private
  repository slug or link, Australian English and the NEAT vs NEAT-AI rule. It
  found no rule those files enforce by review only. Optional and not acted on:
  the probe is described rather than committed, and the record is long.

## Test Plan

- Changed
  `test/ErrorGuidedStructuralEvolution/fixtures/FallbackAnalysisDeadlineWorker.ts`
  (one injected dependency). No assertion was edited or removed.
- `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` with
  `NEAT_AI_DISCOVERY_LIB_PATH` set to a real library: `2 passed | 1 failed`
  before the fixture change ("squash must log its entry", with `output-0` in the
  trace), `3 passed | 0 failed` after.
- The ten #4280 regression files listed in the record's 18:20 recheck:
  `ok | 88 passed | 0 failed`, both without a library and with the real one.
- `./quality.sh --lint-only` and `./quality.sh --check-only`: passed.
- `./quality.sh --skip-discovery`, with `rust_scorer` and the backpropagation
  library built for this run: did not finish. It was stopped by its 1,380 s
  limit part-way through the test suite. The only failure up to then was the
  fixture fault above, now fixed. The full suite has not been completed here, so
  CI has to cover the rest.

<!-- vibe-quality-gate-skipped reason="full test suite did not finish within the run budget; lint, type-check and the #4280 regression files passed" -->
