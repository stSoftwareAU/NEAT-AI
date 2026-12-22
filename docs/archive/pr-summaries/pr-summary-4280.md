## Summary

Adds a dated recheck, "Recheck (22 December 2026, about 19:20 UTC)", to
`docs/archive/investigations/issue-4280-verification.md`. Merged PRs #4286,
#4289, #4291, #4336 and #4370 already delivered every criterion of #4280 that
can be done in this repository, and #4378 repaired the regression test's
fixture. This PR changes no production code and no tests. The new subsection
records:

- The downstream consumer now pins `jsr:@stsoftware/neat-ai@9.1.62`, first at
  its `Develop@4e8f703e` (committed `2026-12-22T18:24:25Z`) and still at its
  newest `deno.json` commit `e320afc1`. Before that it pinned 9.1.60.
- The published 9.1.62 source contains `raceBudget` (`DataRecorderAnalysis.ts`)
  and `CLEANUP_DEADLINE_GRACE_MS` (`DataRecorder.ts`). That is the same check
  the 9.1.58 recheck made.
- The log archive (head `7f5f4197`, `2026-12-22T19:08:55Z`) still holds the same
  four GRQ-3 and Mac-Ultra-M2 logs. None of them has a discovery line, a
  `results are lost` line or a `could not be stopped` line, and no GRQ-7 or
  GRQ-16 log path has had a commit since 20 December.
- The ten #4280 regression files pass on `b42006c8` (`88 passed`).

Part of #4280: the closing production log has to come from a production run on
GRQ-7 or GRQ-16.

## Spec

### Intent and Rationale

- The deferral budget is spent, so this run answers from the data that exists.
  The only new fact since #4380 is the consumer's move to 9.1.62. The archive
  still holds nothing that bears on the fault.

### Essential Design Decisions

- A source pin and an archive with no matching logs are not counted as evidence
  of what a host ran. The closing criterion stays `missing`, marked `external:`.
- The approved issue text is left as written.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@b42006c8cd81 — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was not verified, so I listed the commits myself through the
  GitHub commits API with full paths. Since the issue opened,
  `DataRecorderAnalysis.ts` was changed only by `2118181b` and `837917c5`, and
  `DiscoverStructureAnalysis.ts` only by `2118181b`, `b98b87b1` and `837917c5`.
  All are #4280's own PRs. `INTENT.md` does not exist, and `GRQ-7-nigel.log` is
  a file in the log archive, not in this repository. Classification: **partially
  superseded**. The merged PRs deliver criteria 1–3, and only the external
  closing evidence remains.
- Checked at about 19:20 UTC on 22 December through the GitHub contents and
  commits APIs and JSR:
  - consumer `deno.json` pins 9.1.62 at `4e8f703e`, `4ebac7f2` and `e320afc1`;
    `1e77506b` pinned 9.1.60;
  - JSR published 9.1.62 at `2026-12-22T17:58:49Z` and 9.1.63 at
    `2026-12-22T18:54:13Z`;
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
    J --> P[Consumer pins 9.1.62<br/>2026-12-22 18:24 UTC]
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
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`,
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
  already pins 9.1.62, which contains the fix. An operator on GRQ-7 (or on the
  no-GPU GRQ-16 that the issue comments accept) must run the production runner
  on 9.1.58 or later and copy that run's complete host log. Steps 1–7 of the
  runbook in `docs/archive/investigations/issue-4280-verification.md` cover the
  run and the checks. The log archive never receives a clean run.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`. None of
  them labels a rule as enforced by review only. It checked:
  - that the ten regression files the recheck refers to exist;
  - that no stub or workflow is added;
  - that the missing evidence is not claimed as met;
  - that no private repository slug was added;
  - Australian English and NEAT-AI terminology.

  Two of its optional points were applied:
  - The record now states the 9.1.62 source check, instead of relying on the
    publish date.
  - The search term now matches the 18:20 recheck's case-insensitive
    `Discovery`.

  A third optional point was not applied. It suggested folding the dated
  rechecks into a single status section, which would rewrite earlier PRs'
  records.

## Test Plan

No tests were added, removed or edited.

- `deno test` (read, write, env, ffi, run and net permissions) on
  `test/discovery/NeuronErrorImpactEstimator.ts` and, under
  `test/ErrorGuidedStructuralEvolution/`, `AwaitedCleanupPendingReads.ts`,
  `DiscoverAnalysisChunking.ts`, `DiscoverAnalysisPerChunkTimeout.ts`,
  `DiscoverSquashAnalysis.ts`, `DiscoveryCleanupReporting.ts`,
  `FallbackAnalysisWorkerDeadline.ts`, `FocusSelectionDeadline.ts`,
  `NativeAnalysisDeadline.ts` and `NeuronAnalysisDeadline.ts`:
  `ok | 88 passed | 0 failed`. It ran at `b42006c8`. This PR's commits change
  only documentation on top of that commit.
- `deno test test/docs/ArchiveDocsNoPrivateRepoSlugs.ts test/docs/LiveDocsNoPrivateGrqReference.ts test/scripts/FormatConsistency.ts`
  on the final record: `ok | 17 passed | 0 failed`.
- `./quality.sh --lint-only`: exit 0.

<!-- vibe-quality-gate-skipped reason="./quality.sh failed preflight: 'Native rust_scorer is required (quality.sh default) but was not found.' The binary and its NEAT-AI-scorer checkout are not in this container. The change is documentation only; ./quality.sh --lint-only passed, and the targeted tests above were run instead." -->

Not checked: the full `./quality.sh` test stage (see the note above), and live
production behaviour on any host.
