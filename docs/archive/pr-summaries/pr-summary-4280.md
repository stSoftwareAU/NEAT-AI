## Summary

Adds a dated recheck, "Recheck (22 December 2026, about 20:00 UTC)", to
`docs/archive/investigations/issue-4280-verification.md`. Merged PRs #4286,
#4289, #4291, #4336 and #4370 already delivered every criterion of #4280 that
can be done in this repository, and #4378 repaired the regression test's
fixture. This PR changes no production code and no tests. The new subsection
records:

- The downstream consumer now pins `jsr:@stsoftware/neat-ai@9.1.63`, first at
  its `Develop@6284d73e` (committed `2026-12-22T19:30:43Z`). Before that,
  `e320afc1` pinned 9.1.62.
- The published 9.1.63 source contains `raceBudget` (`DataRecorderAnalysis.ts`)
  and `CLEANUP_DEADLINE_GRACE_MS` (`DataRecorder.ts`).
- The log archive (head `df34039d`, `2026-12-22T19:37:28Z`) still holds the same
  four GRQ-3 and Mac-Ultra-M2 logs. None has a `discovery`, `results are lost`
  or `could not be stopped` match. No GRQ-7 or GRQ-16 log path, including the
  `-degraded` variants, has had a commit since 20 December.
- The ten #4280 regression files pass on `7d747aea` (`88 passed`).

Part of #4280: the closing production log has to come from a production run on
GRQ-7 or GRQ-16.

## Spec

### Intent and Rationale

- The deferral budget is spent, so this run answers from the data that exists.
  The only new fact since #4381 is the consumer's move to 9.1.63. The archive
  still holds nothing that bears on the fault.

### Essential Design Decisions

- A source pin and an archive with no matching logs are not counted as evidence
  of what a host ran. The closing criterion stays `missing`, marked `external:`.
- The approved issue text is left as written.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@7d747aea0b2b — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was not verified, so I listed the commits myself through the
  GitHub commits API with full paths. Since the issue opened,
  `DataRecorderAnalysis.ts` was changed only by `2118181b` (#4286) and
  `837917c5` (#4370), and `DiscoverStructureAnalysis.ts` only by `2118181b`,
  `b98b87b1` (#4289) and `837917c5`. All are #4280's own PRs. `INTENT.md` has no
  commits and does not exist; `GRQ-7-nigel.log` is a file in the log archive,
  not in this repository. Classification: **partially superseded**. The merged
  PRs deliver criteria 1–3, and only the external closing evidence remains.
- Checked at about 20:00 UTC on 22 December through the GitHub contents and
  commits APIs and JSR:
  - consumer `deno.json` pins 9.1.63 at `6284d73e`; `e320afc1` pinned 9.1.62;
  - JSR published 9.1.63 at `2026-12-22T18:54:13Z`; its newest release is 9.1.64
    (`2026-12-22T19:47:40Z`);
  - the four archive logs at `df34039d` each gave 0 case-insensitive matches for
    `discovery|results are lost|could not be stopped`;
  - path queries since `2026-12-20T00:00:00Z` returned 0 commits for
    `GRQ-7-nigel.log`, `GRQ-16-grq.log` and both `-degraded` variants.
- The archive only receives failing or degraded runs. A clean closing log
  therefore has to be copied by an operator on the host.

## Evidence

No production code, test or UI file changes: the PR is documentation only. The
regression tests that guard the fix came with the merged PRs and were re-run on
this branch (see Test Plan).

```mermaid
flowchart LR
    F[Fix merged<br/>#4286–#4370] --> J[JSR 9.1.58+]
    J --> P[Consumer pins 9.1.63<br/>2026-12-22 19:30 UTC]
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
  already pins 9.1.63, which contains the fix. An operator on GRQ-7 (or on the
  no-GPU GRQ-16 that the issue comments accept) must run the production runner
  on 9.1.58 or later and copy that run's complete host log. Steps 1–7 of the
  runbook in `docs/archive/investigations/issue-4280-verification.md` cover the
  run and the checks. The log archive never receives a clean run.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`. None of
  them labels a rule as enforced by review only. It checked that the ten
  regression files the recheck refers to exist, that no stub or workflow is
  added, that the missing evidence is not claimed as met, that no private
  repository slug was added, and Australian English and NEAT-AI terminology. One
  optional point was applied: the path queries now also cover the `-degraded`
  log variants, as earlier rechecks did. A second optional point, folding the
  dated rechecks into one status section, was not applied because it would
  rewrite earlier PRs' records.

## Test Plan

No tests were added, removed or edited.

- `deno test -A --parallel` on `test/discovery/NeuronErrorImpactEstimator.ts`
  and, under `test/ErrorGuidedStructuralEvolution/`,
  `AwaitedCleanupPendingReads.ts`, `DiscoverAnalysisChunking.ts`,
  `DiscoverAnalysisPerChunkTimeout.ts`, `DiscoverSquashAnalysis.ts`,
  `DiscoveryCleanupReporting.ts`, `FallbackAnalysisWorkerDeadline.ts`,
  `FocusSelectionDeadline.ts`, `NativeAnalysisDeadline.ts` and
  `NeuronAnalysisDeadline.ts`: `ok | 88 passed | 0 failed`. It ran at
  `7d747aea`. This PR's commits change only documentation on top of that commit.
- `deno test test/docs/ArchiveDocsNoPrivateRepoSlugs.ts` on the record:
  `ok | 1 passed | 0 failed`.
- `./quality.sh --lint-only`: exit 0.

<!-- vibe-quality-gate-skipped reason="./quality.sh failed preflight: 'Native rust_scorer is required (quality.sh default) but was not found.' The binary and its NEAT-AI-scorer checkout are not in this container. The change is documentation only; ./quality.sh --lint-only passed, and the targeted tests above were run instead." -->

Not checked: the full `./quality.sh` test stage (see the note above), and live
production behaviour on any host.
