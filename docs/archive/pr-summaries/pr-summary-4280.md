## Summary

Records the closing production evidence for #4280: a GRQ-7 log on 9.1.42, with
the GPU off, in which a discovery completes and its `evolveDir` tears down with
no `results are lost` and no `could not be stopped` line. This is a
documentation-only change to
`docs/archive/investigations/issue-4280-verification.md`. The production fixes
were merged earlier in #4286, #4289, #4291, #4336 and #4370.

- **Closing evidence:** GRQ-7 publishes the end of each recent run log to the
  public `GRQ-health` repository, whether the run passed or failed. Earlier
  searches looked only at the failure-log archive and missed it.
- **Limit:** the quoted discovery is small, and some discoveries also finished
  cleanly before the fix. The log meets the criterion as written. The proof of
  cause is the controlled reproduction already in the record.
- **Also recorded:** a GRQ-11 run on 9.1.42 with the GPU on, and corrections to
  the runbook. Both are supporting material, not the closing evidence.

Closes #4280.

## Spec

### Intent and Rationale

- The record said that green runs are never published, so only an operator could
  supply the log. That was wrong, and it kept the issue open.

### Essential Design Decisions

- **9.1.42 is treated as the fixed release.** It is the first release with
  #4336, the change that removed the fault in the controlled reproduction. The
  issue names no version. The runbook asks for 9.1.58 or later so as to include
  #4370, which is stricter than the issue.
- No published snapshot holds a whole request-to-teardown interval on 9.1.58 or
  later. The record lists the three that exist and why each falls short.
- The rechecks of the failure-log archive are kept as history, under a note that
  says their conclusion was wrong.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@41b2c47021e1 — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified, so the commits were listed through the GitHub
  API with full paths. Only #4280's own PRs changed `DataRecorderAnalysis.ts`
  and `DiscoverStructureAnalysis.ts`, and `INTENT.md` has no commits.
  Classification: **partially superseded**. Criteria 1 to 3 are already merged.
- The GRQ-7 log is `docs/GRQ-7/node-nigel.log` at `GRQ-health` commit
  `0599437c`. The GRQ-11 log is in a private archive at commit `15efa552`.

## Evidence

No UI change. From the GRQ-7 snapshot, with its line numbers:

```text
 12 [WorkerHandler] Posting discovery request to worker (taskID: 2)
 17 [neat-ai] running version 9.1.42
102 [Discovery 1646b4ce-...] Rust synapse analysis unavailable (... (NEAT_AI_DISCOVERY_GPU=off disables discovery's GPU probe and GPU-only analysis on this host)) ...
143 [Discovery 1646b4ce-...] [discovery-analysis] analysis=squash neuron=neuron-893648379 phase=exited outcome=candidate elapsedMs=716
193 Discovery 1646b4ce-... analysis complete, total time 8s 137ms, starting cleanup...
238 [Worker] Returning discovery response (taskID: 2, removalCandidates=0)...
266 [evolveDir] teardown complete: 6 worker(s) terminated, 0 detached; replay queue drained
```

All 51 GRQ-7 and GRQ-16 snapshots since 14 December were read. None of the 20
taken on 9.1.42 or later has either failure line; eight of the 31 earlier ones
do. Only seven of the 20 show a teardown, and ten were cut off during a
discovery by the runner's own time budget.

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
- **met** — Closing evidence: a quoted GRQ-7 log on the fixed release where a
  discovery completes and its `evolveDir` teardown has no `results are lost` and
  no `could not be stopped` line. — evidence: "Closing production evidence" in
  `docs/archive/investigations/issue-4280-verification.md`, quoting GRQ-7 on
  9.1.42 — reviewer: met (on the issue's wording; the reviewer called it weak as
  proof of the fix by itself, because the discovery is small and a clean run
  also exists on 9.1.38)
- **unrequested** — The GRQ-11 production-run section, the runbook corrections
  and the edited archive-history paragraphs — reviewer: unrequested — reason:
  they record and correct how the closing evidence was searched for

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

The repository has no `CODING-STANDARDS.md`, so the reviewer used `AGENTS.md`,
`docs/ENGINEERING_PRINCIPLES.md`, `docs/DOC_STYLE.md` and `CONTRIBUTING.md`. An
earlier review of this branch found four more violations, all fixed in earlier
commits.

- **violation** — An organisation-qualified link failed the archive-docs guard
  `test/docs/ArchiveDocsNoPrivateRepoSlugs.ts` — evidence:
  `docs/archive/investigations/issue-4280-verification.md` — reason: fixed in
  this diff
- **violation** — The GRQ-11 section and the runbook contradicted the choice of
  9.1.42 as the fixed release (`docs/DOC_STYLE.md` rules 4 and 8) — evidence:
  `docs/archive/investigations/issue-4280-verification.md` — reason: fixed in
  this diff
- **violation** — Wrong count of interrupted discoveries, wrong reason for a
  missing teardown, and an incomplete caller-receipt argument
  (`docs/DOC_STYLE.md` rule 4) — evidence:
  `docs/archive/investigations/issue-4280-verification.md` — reason: fixed in
  this diff
- **violation** — This summary still said the evidence was missing — evidence:
  `docs/archive/pr-summaries/pr-summary-4280.md` — reason: fixed in this diff
- **violation** — Superseded rechecks are kept inline (`docs/DOC_STYLE.md` rules
  4 and 5) — evidence: `docs/archive/investigations/issue-4280-verification.md`
  — reason: not fixed; the reviewer called it non-blocking, and a note marks
  them as superseded
- **clean** — Quoted log lines, line numbers and checksum against the raw log,
  source claims at 9.1.42, Australian English, NEAT vs NEAT-AI naming, internal
  links and sensitive content.

## Test Plan

- No test was added or changed.
- The test files that name Issue #4280: `ok | 88 passed | 0 failed`.
- `./quality.sh --lint-only` and `./quality.sh --check-only`: passed.
- `test/docs/*.ts` with `test/scripts/FormatConsistency.ts`: 319 passed, 3
  failed. All three failures are `RustTrainDirError`: this container does not
  have `libneat_ai_backpropagation`. They are in
  `test/docs/AgentsLoggingExample.ts`, `test/docs/PerformanceTuningPublicApi.ts`
  and `test/docs/TrainingDocsFacts.ts`, and none reads the edited file.
- A wider `deno test` run gave 9,729 passed and 225 failed. Nearly all the
  errors are the same missing trainer library. The remaining few were not traced
  one by one; this change touches no code.
- The full `./quality.sh` suite was not run, so CI has to cover it.

<!-- vibe-quality-gate-skipped reason="documentation-only change; the full suite needs the native trainer library this container lacks, and an earlier run on this issue did not finish within 1,380 s; lint, type-check, docs and #4280 regression tests were run" -->
