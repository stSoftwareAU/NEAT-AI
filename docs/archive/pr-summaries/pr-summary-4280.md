## Summary

Records the first production log that shows discovery completing with the main
fix (#4336), and corrects the runbook for collecting the closing GRQ-7 log. This
is a documentation-only change to
`docs/archive/investigations/issue-4280-verification.md`. The production fixes
were merged earlier in #4286, #4289, #4291, #4336 and #4370.

- **New evidence:** a published log from GRQ-11 on 9.1.42 shows three
  discoveries completing and a clean `evolveDir` teardown. One squash analysis
  exited `outcome=candidate` in 1.2 s; that is the branch that used to hang. The
  same discovery reached its analysis deadline and still answered.
- **Correction:** the record said the log archive could never hold the closing
  evidence. It can: a run that fails at a later stage is published even when its
  `evolveDir` was clean. The runbook now has one rule for what counts, the
  "evidence interval", and accepts such a log.

GRQ-11 is not GRQ-7 and its GPU was on, so this is not the closing evidence.

Part of #4280: only the GRQ-7 log is outstanding.

## Spec

### Intent and Rationale

- Under the old wording, a GRQ-7 or GRQ-16 log that met the criterion would have
  been rejected because it came from the archive. That left copying a file by
  hand from the host as the only way to finish.

### Essential Design Decisions

- The evidence interval runs without a gap from the discovery's request through
  teardown and normal return. The issue asks for a completed discovery and its
  teardown, so lines omitted before that interval do not disqualify a log. They
  are recorded as not seen.
- The GRQ-11 run is recorded as supporting evidence only. The closing criterion
  stays missing.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@41b2c47021e1 — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified, so the commits were listed through the GitHub
  API with full paths. Only #4280's own PRs changed `DataRecorderAnalysis.ts`
  and `DiscoverStructureAnalysis.ts`, and `INTENT.md` has no commits.
  Classification: **partially superseded**. Criteria 1 to 3 are already merged.
- On 23 December the downstream consumer pins 9.1.68, which contains every fix.
- The log archive is private. The quoted log is `GRQ-11-nigel.log` at archive
  commit `15efa552`.

## Evidence

No UI change. The archive search covered the 473 log versions pushed since #4336
merged. One contains `[discovery-analysis]` lines:

| Discovery  | Squash analyses entered / exited | `outcome=candidate` | Analysis complete after |
| ---------- | -------------------------------: | ------------------: | ----------------------: |
| `ffe633a2` |                            2 / 2 |                   0 |                  53.2 s |
| `c29f26e8` |                            2 / 2 |                   0 |                  53.4 s |
| `3355c8b8` |                            6 / 6 |                   1 |                  51.3 s |

```text
[Discovery 3355c8b8-...] [discovery-analysis] analysis=squash neuron=581b5c56-... phase=exited outcome=candidate elapsedMs=1195
Discovery 3355c8b8-... analysis timeout reached after evaluating 6 neuron(s)
[Worker] Returning discovery response (taskID: 8, removalCandidates=53)...
[evolveDir] teardown complete: 12 worker(s) terminated, 0 detached; replay queue drained
```

The published text has no `results are lost` and no `could not be stopped` line.
It omits 3,031 lines from the middle of the run, and no line shows the caller
receiving a response.

## Reproduction

- **symptom** — with the GPU off, a discovery goes silent during squash analysis
  and never answers, so its worker is terminated with "results are lost"
- **status** — `partial` — reason: no production code changes here, so nothing
  was run red then green in this PR. The fault was reproduced on 9.1.24 and
  absent on 9.1.68 in an earlier container run on a synthetic creature, recorded
  in `docs/archive/investigations/issue-4280-verification.md`
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (already merged)

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Find what the worker is doing when it goes silent. At minimum, log
  entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts` and
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`, merged
  earlier — reviewer: met
- **met** — A discovery past its analysis deadline always answers its request,
  with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`,
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorder.ts` and
  `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts`, merged
  earlier — reviewer: met
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`,
  merged earlier — reviewer: met
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  post-release verification in production. It needs a run on GRQ-7 (or GRQ-16)
  on NEAT-AI 9.1.58 or later, taken from the host or from a published log that
  holds the evidence interval, following the "Verification runbook" in
  `docs/archive/investigations/issue-4280-verification.md`.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

The repository has no `CODING-STANDARDS.md`, so the reviewer used `AGENTS.md`,
`docs/ENGINEERING_PRINCIPLES.md`, `docs/DOC_STYLE.md` and `CONTRIBUTING.md`. All
four violations are breaches of `docs/DOC_STYLE.md` rule 4 (fact-check claims).

- **violation** — False claim about which logs the earlier rechecks searched —
  evidence: `docs/archive/investigations/issue-4280-verification.md:551` —
  reason: fixed in this diff
- **violation** — Log truncation was both disqualifying and acceptable —
  evidence: `docs/archive/investigations/issue-4280-verification.md:583` —
  reason: fixed in this diff
- **violation** — The relaxed evidence rule conflicted with other runbook steps
  — evidence: `docs/archive/investigations/issue-4280-verification.md:616` —
  reason: fixed in this diff
- **violation** — Two different descriptions of what the archive publishes —
  evidence: `docs/archive/investigations/issue-4280-verification.md:226` —
  reason: fixed in this diff
- **clean** — Quoted log strings against source, release claims, private
  repository references, Australian English, NEAT vs NEAT-AI naming and internal
  links. The reviewer found no rule those files enforce by review only.

## Test Plan

- No test was added or changed.
- The test files that name Issue #4280: `ok | 88 passed | 0 failed`.
- `./quality.sh --lint-only` and `./quality.sh --check-only`: passed.
- `test/docs/*.ts` with `test/scripts/FormatConsistency.ts`: 319 passed, 3
  failed. All three failures are `RustTrainDirError`: this container does not
  have `libneat_ai_backpropagation`. They are in
  `test/docs/AgentsLoggingExample.ts`, `test/docs/PerformanceTuningPublicApi.ts`
  and `test/docs/TrainingDocsFacts.ts`, and none reads the edited file.
- The full `./quality.sh` suite was not run, so CI has to cover it.

<!-- vibe-quality-gate-skipped reason="documentation-only change; the full suite needs the native trainer library this container lacks, and an earlier run on this issue did not finish within 1,380 s; lint, type-check, docs and #4280 regression tests were run" -->
