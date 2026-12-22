## Summary

Adds a dated recheck, "Recheck (22 December 2026, about 21:35 UTC)", to
`docs/archive/investigations/issue-4280-verification.md`. Merged PRs #4286,
#4289, #4291, #4336 and #4370 already delivered every criterion of #4280 that
can be done in this repository, and #4378 repaired the regression test's
fixture. This PR changes no production code and no tests. The new subsection
records:

- The downstream consumer now pins `jsr:@stsoftware/neat-ai@9.1.65`, and its
  newest `deno.json` commit is `Develop@e2a7ebff` (`2026-12-22T21:27:30Z`). The
  published 9.1.65 source contains `raceBudget` (`DataRecorderAnalysis.ts`, 5
  matches) and `CLEANUP_DEADLINE_GRACE_MS` (`DataRecorder.ts`, 3 matches).
- Triage commit `73bbd2d9` (`2026-12-22T21:01:10Z`) removed the four GRQ-3 and
  Mac-Ultra-M2 logs, and the archive's root listing is now empty. No GRQ-7 or
  GRQ-16 log path, including the `-degraded` variants, has had a commit since 20
  December.
- The ten #4280 regression files pass on `7e6b3428` (`88 passed`).

Part of #4280: the closing production log has to come from a production run on
GRQ-7 or GRQ-16.

## Spec

### Intent and Rationale

- The deferral budget is spent, so this run answers from the data that exists.
  The new facts since #4383 are the consumer's move to 9.1.65 and the emptied
  archive. Neither is evidence about the fault.

### Essential Design Decisions

- A source pin and an empty archive are not counted as evidence of what a host
  ran. The closing criterion stays `missing`, marked `external:`.
- The approved issue text is left as written.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@7e6b34287180 — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was not verified, so I listed the commits through the GitHub
  commits API with full paths. Since the issue opened, `DataRecorderAnalysis.ts`
  was changed only by `2118181b` (#4286) and `837917c5` (#4370), and
  `DiscoverStructureAnalysis.ts` only by `2118181b`, `b98b87b1` (#4289) and
  `837917c5`. All are #4280's own PRs. `INTENT.md` has no commits and does not
  exist. `src/discovery/NeuronErrorImpactEstimator.ts` was read at the head:
  `#computeShares` is a single reverse-index pass, so the exponential walk
  raised in the issue comments is gone. Classification: **partially
  superseded**. The merged PRs deliver criteria 1–3, and only the external
  closing evidence remains.
- Checked at about 21:35 UTC on 22 December through the GitHub commits and
  contents APIs and JSR:
  - the archive's root listing at `73bbd2d9` is empty, and that commit's message
    lists no discovery problem;
  - path queries since `2026-12-20T00:00:00Z` returned 0 commits for
    `GRQ-7-nigel.log`, `GRQ-16-grq.log` and both `-degraded` variants;
  - JSR's newest release is 9.1.66.
- The archive only receives failing or degraded runs. A clean closing log
  therefore has to be copied by an operator on the host, following the record's
  runbook.

## Evidence

No production code, test or UI file changes: the PR is documentation only. The
regression tests that guard the fix came with the merged PRs and were re-run on
this branch (see Test Plan).

```mermaid
flowchart LR
    F[Fix merged<br/>#4286–#4370] --> J[JSR 9.1.58+]
    J --> P[Consumer pins 9.1.65]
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
  and no `could not be stopped` line. — reviewer: missing — reason: external: an
  operator on GRQ-7 (or GRQ-16) must run the production runner on NEAT-AI 9.1.58
  or later with discovery enabled and `log: 1`. They then copy the complete host
  log (`~/logs/node-<pid>.log`) and add a sanitised excerpt to
  `docs/archive/investigations/issue-4280-verification.md`, following its
  "Verification runbook". The archive is empty as of `73bbd2d9`, and a clean run
  is never pushed there.
- **unrequested** — the dated 21:35 UTC recheck subsection in
  `docs/archive/investigations/issue-4280-verification.md` — reviewer:
  unrequested — reason: it records, for the closing criterion, that the evidence
  is still absent. It is documentation only and changes no behaviour.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer
  checked `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`.
  It found no violation. Areas checked: documentation-only scope, no new test
  named, the match counts agree with the checkout's sources, no private
  repository slug or link (principles 11 and 13), Australian English, and the
  NEAT vs NEAT-AI rule. It found no rule those files say is enforced by review
  only. Optional and not acted on: the rechecks could be condensed (DOC_STYLE
  rule 5), and the 9.1.65 pin's first commit is not named.

## Test Plan

- No test added or edited.
- `deno test --no-prompt --allow-read --allow-write --allow-env --allow-ffi --allow-run --allow-net`,
  run from `test/ErrorGuidedStructuralEvolution`, over the ten #4280 regression
  files that `docs/archive/investigations/issue-4280-verification.md` lists in
  its 18:20 recheck. Result on `7e6b3428`: `ok | 88 passed | 0 failed`.
- `deno fmt --check docs/archive/investigations/issue-4280-verification.md`
  reported no changes.
- `test/docs/ArchiveDocsNoPrivateRepoSlugs.ts` and
  `test/docs/LiveDocsNoPrivateGrqReference.ts` (with `--allow-write`):
  `ok | 15 passed | 0 failed`.
- `./quality.sh < /dev/null` stopped before its test stage with
  `❌ Native rust_scorer is required (quality.sh default) but was not found.`
  This container has no `rust_scorer` binary, which is an environment gap and
  not a fault in this change.
  `./quality.sh --skip-tests --skip-discovery --skip-wasm < /dev/null` (format,
  lint, bash syntax, type-check) exited 0.

<!-- vibe-quality-gate-skipped reason="test stage needs the native rust_scorer binary, absent from this container; fmt/lint/check stages passed" -->
