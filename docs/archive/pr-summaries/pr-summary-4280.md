## Summary

Adds a dated recheck, "Recheck (22 December 2026, about 18:20 UTC)", to
`docs/archive/investigations/issue-4280-verification.md`. Merged PRs #4286,
#4289, #4291, #4336 and #4370 already delivered every criterion of #4280 that
can be done in this repository. #4377 was record-only. #4378 recorded a recheck
and also repaired the `FallbackAnalysisDeadlineWorker.ts` fixture (deep-creature
budget raised to `SUPPLIED_CREATURE_BUDGET_MS = 600_000`) and the assertion
messages in `FallbackAnalysisWorkerDeadline.ts`. This PR changes no production
code and no tests. The new subsection records:

- The downstream consumer now pins `jsr:@stsoftware/neat-ai@9.1.60`, from its
  `Develop@dbdc474c` (committed `2026-12-22T16:18:03Z`). Before that it pinned
  9.1.59.
- The log archive (head `d403b967`, `2026-12-22T18:11:25Z`) holds four logs from
  GRQ-3 and Mac-Ultra-M2. None of them has a discovery line, a
  `results are lost` line or a `could not be stopped` line. Since 20 December
  there has been no commit to any GRQ-7 or GRQ-16 log path.
- The ten #4280 regression files (each names Issue #4280) pass on top of this
  branch's base (`88 passed`), the same set the two earlier rechecks name.

Part of #4280: the closing production log has to come from a production run on
GRQ-7 or GRQ-16.

## Spec

### Intent and Rationale

- The deferral budget is spent, so this run answers from the data that exists.
  The only new fact since #4378 is the consumer's move to 9.1.60. The archive
  still holds nothing that bears on the fault.

### Essential Design Decisions

- A source pin and an archive with no matching logs are not counted as evidence
  of what a host ran. The closing criterion stays `missing`, marked `external:`.
- The approved issue text is left as written.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@2fe313290c05 — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was not verified. Classification: **partially superseded**.
  Merged #4286, #4289, #4291, #4336 and #4370 deliver criteria 1–3. #4377 was
  record-only; #4378 recorded a recheck and also repaired the
  `FallbackAnalysisDeadlineWorker.ts` fixture and its assertion messages.
  `INTENT.md` does not exist. Only the external closing evidence remains.
- Checked at about 18:20 UTC on 22 December through the GitHub contents and
  commits APIs:
  - consumer `deno.json` pins 9.1.60 at `dbdc474c` and at `1e77506b`;
  - the four archive logs each gave 0 matches for
    `discovery|results are lost|could not be stopped` (case-insensitive);
  - path queries since `2026-12-20T00:00:00Z` returned 0 commits for each of the
    four GRQ-7/GRQ-16 log paths.
- The archive only receives failing or degraded runs. A clean closing log
  therefore has to be copied by an operator on the host.

## Evidence

No production code, test or UI file changes: the PR is documentation only. The
regression tests that guard the fix came with the merged PRs and were re-run on
this branch (see Test Plan).

```mermaid
flowchart LR
    F[Fix merged<br/>#4286–#4370] --> J[JSR 9.1.58+]
    J --> P[Consumer pins 9.1.60<br/>2026-12-22 16:18 UTC]
    P --> O[Operator run on GRQ-7 / GRQ-16<br/>copy host log]
    O --> C[Closing evidence<br/>still missing]
```

## Reproduction

- **symptom** — on a GPU-off host the discovery worker goes silent after
  `analyze harmful` and never answers its request. Teardown then logs "their
  results are lost" and "could not be stopped" (the GRQ-7 and GRQ-16 logs quoted
  in the issue).
- **status** — `not-run` — reason: this PR changes no production code. The
  regression tests came with the merged PRs (#4289, #4336, #4370), whose
  summaries record each one failing before its fix and passing after.
  Reproducing on a real host needs a production run on GRQ-7 or GRQ-16, which
  this container cannot do.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (merged #4289; later changed by #4336 and #4378). It passes on this branch.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Find what the worker is doing when it goes silent. At minimum, log
  entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts`,
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` (merged
  #4286/#4289) — reviewer: met
- **met** — A discovery past its analysis deadline always answers its request,
  with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`,
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorder.ts`,
  `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts`,
  `test/ErrorGuidedStructuralEvolution/FocusSelectionDeadline.ts`,
  `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts` (merged
  #4286/#4289/#4291/#4370) — reviewer: met
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (merged #4289; later changed by #4336 and #4378) — reviewer: met
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  this needs verification in production after release. The downstream consumer
  already pins 9.1.60, which contains the fix. An operator on GRQ-7 (or on the
  no-GPU GRQ-16 that the issue comments accept) must run the production runner
  on 9.1.58 or later and copy that run's complete host log. Steps 1–7 of the
  runbook in `docs/archive/investigations/issue-4280-verification.md` cover the
  run and the checks. The log archive never receives a clean run.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`. None of
  them labels a rule as enforced by review only. It checked:
  - that the ten named test files exist;
  - that `raceBudget` and `CLEANUP_DEADLINE_GRACE_MS` exist;
  - that the cross-reference to the 15:30 recheck is accurate;
  - that the missing evidence is not claimed as met;
  - that no private repository slug was added;
  - Australian English and NEAT-AI terminology.

  One of its optional points was applied: the record now says all four archive
  logs were searched. The pre-PR verifier later found that three of the ten test
  files first named were not #4280 files; the record and this summary now name
  the actual #4280 set, which gives 88 tests.

## Test Plan

No tests were added, removed or edited.

- `deno test -A` on `test/discovery/NeuronErrorImpactEstimator.ts` and, under
  `test/ErrorGuidedStructuralEvolution/`, `AwaitedCleanupPendingReads.ts`,
  `DiscoverAnalysisChunking.ts`, `DiscoverAnalysisPerChunkTimeout.ts`,
  `DiscoverSquashAnalysis.ts`, `DiscoveryCleanupReporting.ts`,
  `FallbackAnalysisWorkerDeadline.ts`, `FocusSelectionDeadline.ts`,
  `NativeAnalysisDeadline.ts` and `NeuronAnalysisDeadline.ts`:
  `ok | 88 passed | 0 failed`. Run at `610d4468`, which changes only
  documentation on top of `2fe31329`.
- `deno test test/docs/ArchiveDocsNoPrivateRepoSlugs.ts test/docs/LiveDocsNoPrivateGrqReference.ts test/scripts/FormatConsistency.ts`
  on the final record: `ok | 17 passed | 0 failed`.
- `deno fmt --check docs/archive/investigations/issue-4280-verification.md`:
  passed.
- `./quality.sh --lint-only`: exit 0.

<!-- vibe-quality-gate-skipped reason="./quality.sh failed preflight: 'Native rust_scorer is required (quality.sh default) but was not found.' The binary and its NEAT-AI-scorer checkout are not in this container. The change is documentation only; ./quality.sh --lint-only passed, and the targeted tests above were run instead." -->

Not checked: the full `./quality.sh` test stage (see the note above), and live
production behaviour on any host.
