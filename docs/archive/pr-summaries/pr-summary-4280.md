## Summary

Adds a dated recheck to
`docs/archive/investigations/issue-4280-verification.md`. Every agent-doable
criterion of #4280 was already delivered by merged PRs #4286, #4289, #4291,
#4336 and #4370, and this PR changes documentation only. The new subsection
records:

- JSR 9.1.59, published from `2acf559b` (the #4374 merge), contains #4370 and is
  the newest release. The downstream consumer still pins 9.1.57, which does not.
  The log archive has nothing new from GRQ-7 or GRQ-16.
- The 88 tests in the ten #4280 regression files pass at `2acf559b`.
- Why the issue keeps returning to implementation. The Vibe Coder worker's
  mixed-verification intake (`classifyCriterion` in
  `worker/deno/lib/mixed_verification_intake.ts`, stSoftwareAU/VibeCoder#5971)
  is meant to split post-release evidence into its own issue. It does not
  recognise the closing criterion, because "a quoted GRQ-7 log on the fixed
  release" has none of its post-release context phrases. So no evidence
  successor is filed, and the code issue is retried with no code left to write.

Part of #4280: the closing production log has to come from a production run.

## Spec

### Intent and Rationale

- No code work remains. The new fact is the cause of the retry loop, and it
  lives in the worker, not in this repository. Recording it with its source
  location lets an operator route the fix to the Vibe Coder repository.

### Essential Design Decisions

- The approved issue text is left as written. Rewording the criterion just to
  trip the classifier would quietly change approved scope.
- Absence of a log in the archive, and the consumer's source pin, are still not
  counted as evidence of what a host ran.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@2acf559b1f35 — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified. This run checked the PRs raised for this issue:
  #4286, #4289, #4291, #4336, #4359, #4370, #4372 and #4374 are all merged into
  `Develop`. `INTENT.md` does not exist. Classification: **partially
  superseded**. Criteria 1–3 are met by those merged PRs, and only the external
  closing evidence remains.
- Checked at about 13:30 UTC on 22 December:
  - JSR 9.1.59 was published at `2026-12-22T12:33:26Z` by Publish run
    51058273647. Its published `DataRecorderAnalysis.ts` contains `raceBudget`
    and its `DataRecorder.ts` contains `CLEANUP_DEADLINE_GRACE_MS`.
  - The consumer is at `Develop@8853596e`, pinning 9.1.57.
  - The archive head is `0df2b3f4`, a degraded green run from another host. No
    commits touch the GRQ-7 or GRQ-16 log paths, or their `-degraded` variants,
    since 9.1.58.
- The consumer has no open issue for the pin bump, so there is no open issue to
  name in a `## Blocked:` deferral. The intake gap belongs to
  stSoftwareAU/VibeCoder. This run's `gh` writes reach only this repository, so
  it could not file an issue there.

## Evidence

Documentation only: no code or UI files. The external facts came from jsr.io,
the GitHub Actions run list and the GitHub contents and commits APIs. The
classifier was read from the public VibeCoder repository at its default branch.

```mermaid
flowchart LR
    I[Issue #4280<br/>3 code criteria + 1 log criterion] --> C{Intake classifier<br/>post-release phrase?}
    C -- "no: 'on the fixed release'" --> R[Kept as code work<br/>retried with nothing to code]
    C -- "yes" --> S[Evidence successor issue<br/>code issue can close]
```

## Reproduction

- **symptom** — on a GPU-off host the discovery worker goes silent after
  `analyze harmful`, never answers its request, and teardown logs "their results
  are lost" / "could not be stopped" (GRQ-7 and GRQ-16 logs quoted in the
  issue).
- **status** — `not-run` — reason: this PR changes no code. The regression tests
  came with the merged PRs (#4289, #4336, #4370), whose summaries record them
  failing before each fix and passing after. Reproducing on a real host needs a
  production run on GRQ-7 or GRQ-16, which this container cannot do.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (merged #4289), unchanged here and passing at `2acf559b`.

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
  `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts` (merged
  #4286/#4289/#4291/#4370) — reviewer: met
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (merged #4289) — reviewer: met
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  post-release verification in production. The downstream consumer must move its
  pin from 9.1.57 to NEAT-AI 9.1.58 or later (9.1.59 is current). An operator on
  GRQ-7 (or the no-GPU GRQ-16 accepted in the issue comments) must then run the
  production runner and copy that run's complete host log. Steps 1–7 of the
  runbook in `docs/archive/investigations/issue-4280-verification.md` cover the
  run and the checks. The log archive never receives a clean run.
- **unrequested** — the "Why the issue keeps returning to implementation"
  paragraph about the Vibe Coder intake classifier — reviewer: unrequested —
  reason: it records why this issue keeps being retried with no code left, and
  names the owning repository so the fix can be routed there.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`. None of
  them marks a rule as enforced by review only. It checked:
  - facts against the code (`raceBudget`, `CLEANUP_DEADLINE_GRACE_MS`, version
    9.1.59, the ten test files and 88 tests);
  - that the named files exist;
  - no private repository slug (it checked the `test/_privateRepoRefs.ts`
    pattern);
  - that the missing evidence is not claimed as met;
  - Australian English and NEAT-AI terminology.

  Two of its optional points were applied: a link to the classifier's source
  issue, and narrowing "every retry finds nothing" to retries since #4370.

## Test Plan

No tests were added or modified.

- `deno test --allow-all` on the nine #4280 files under
  `test/ErrorGuidedStructuralEvolution/` plus
  `test/discovery/NeuronErrorImpactEstimator.ts`: 88 passed, 0 failed, at
  `2acf559b`. The head differs from it only in documentation.
- `deno test --allow-all test/docs/NoPrivateGrqIssueSlugs.ts test/docs/ArchiveDocsNoPrivateRepoSlugs.ts test/docs/LiveDocsNoPrivateGrqReference.ts test/docs/PrivateRepoRefScanner.ts`:
  39 passed, 0 failed, on the edited record.
- `deno fmt --check docs/archive/investigations/issue-4280-verification.md`:
  passed.

<!-- vibe-quality-gate-skipped reason="./quality.sh failed preflight: the native rust_scorer binary is not in this container. A ./quality.sh --skip-tests run was then stopped by its 900 s timeout before finishing. Docs-only change; the targeted checks above were run instead." -->

Not checked: the full `./quality.sh` gate (see the note above), and live
production behaviour on any host.
