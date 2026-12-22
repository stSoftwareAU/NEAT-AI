## Summary

Records in `docs/archive/investigations/issue-4280-verification.md` that JSR
9.1.58 is the first published release containing every #4280 fix, including
#4370. The code criteria were delivered by merged PRs #4286, #4289, #4291, #4336
and #4370. This PR changes documentation only:

- the introduction no longer says that no JSR release contains #4370;
- a new "Recheck (22 December 2026, after 9.1.58)" subsection records the 9.1.58
  publication (from `00b2987d`, verified to contain `raceBudget` and
  `CLEANUP_DEADLINE_GRACE_MS`), the downstream consumer's pin (still 9.1.57,
  which lacks #4370), and the unchanged archive head;
- runbook step 1 says 9.1.58 has been checked and does contain the fix.

Part of #4280: the closing GRQ-7 (or GRQ-16) production log still has to come
from a production run.

## Spec

### Intent and Rationale

- Every agent-doable criterion is already merged, and the time-deferral budget
  is spent. The one new fact since #4372 is that the fixed release now exists on
  JSR, which is the precondition for the external closing step. Recording it
  removes the runbook's "no release contains the fix yet" state.

### Essential Design Decisions

- The record still does not count a source pin, or an absent archive log, as
  evidence of what a host ran.
- Earlier dated rechecks stay as history. Only present-tense claims that 9.1.58
  made false were reworded.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@00b2987d691b — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified. This run checked the merged PRs for this issue:
  #4286, #4289, #4291, #4336, #4359, #4370 and #4372 are all merged. `INTENT.md`
  does not exist. Classification: **partially superseded**. Criteria 1–3 are met
  by those merged PRs, and only the external closing evidence remains.
- Checked at about 12:00 UTC on 22 December: JSR 9.1.58 was published at
  `2026-12-22T11:49:44Z` by Publish run 51049767799 from `00b2987d`. Its
  `DataRecorderAnalysis.ts` matches that commit apart from imports. The
  consumer's `Develop@8853596e` pins `jsr:@stsoftware/neat-ai@9.1.57`. The
  archive head is still `7b5fe244` (08:38 UTC), with nothing from GRQ-7 or
  GRQ-16.
- No open issue in the consumer repository owns the pin bump, so this run has no
  issue to depend on for a `## Blocked:` deferral.

## Evidence

Documentation only, with no code or UI files. The external facts were read from
jsr.io, the GitHub Actions run list and the GitHub contents API on 22 December.

```mermaid
flowchart LR
    F[#4370 merged] --> J[JSR 9.1.58<br/>contains #4370]
    J --> P[Consumer pin moves<br/>9.1.57 → ≥ 9.1.58]
    P --> R[Run on GRQ-7 / GRQ-16]
    R --> E[Copy host log<br/>closing evidence]
```

## Reproduction

- **symptom** — on a GPU-off host the discovery worker goes silent after
  `analyze harmful`, never answers its request, and teardown logs "their results
  are lost" / "could not be stopped" (GRQ-7 and GRQ-16 logs quoted in the
  issue).
- **status** — `not-run` — reason: this PR changes no code. The regression tests
  came with the merged PRs (#4289, #4336, #4370), and #4370's summary records
  them failing before its fix and passing after. Reproducing on a real host
  needs a production run on GRQ-7 or GRQ-16, which this container cannot do.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (merged #4289), unchanged here.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Find what the worker is doing when it goes silent. At minimum, log
  entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts`,
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (merged #4286/#4289) — reviewer: met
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
  the downstream consumer must move its pin from 9.1.57 to NEAT-AI 9.1.58 or
  later, and an operator on GRQ-7 (or the no-GPU GRQ-16 accepted in the issue
  comments) must run the production runner and copy that run's complete host log
  (`~/logs/node-<pid>.log`, or `node-<pid>.log.gz` once a later run has
  started). Steps 1–7 of the runbook in
  `docs/archive/investigations/issue-4280-verification.md` cover the run and the
  checks. The production log archive never receives a clean run.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`. It
  found no rule marked review-only. Checked: accuracy against the repository
  (`raceBudget` and `CLEANUP_DEADLINE_GRACE_MS` exist in the named files, and
  `00b2987d` is the #4372 merge), internal consistency of the release floor,
  evidence honesty (principle 13), no private repository slugs (principle 11),
  and Australian English. It also noted that the previous PR summary's "no JSR
  release containing #4370 existed" was stale. This replaced summary resolves
  that.

## Test Plan

No tests were added or edited.

- `deno test --no-prompt --allow-read --allow-write --allow-env --allow-run test/docs/ArchiveDocsNoPrivateRepoSlugs.ts test/docs/LiveDocsNoPrivateGrqReference.ts test/scripts/FormatConsistency.ts < /dev/null`
  on the final doc: `ok | 17 passed | 0 failed`.
- `./quality.sh --skip-tests --skip-discovery --skip-wasm < /dev/null`: exit 0
  (format, lint, bash syntax, type check, gitleaks, parity gate), and the tree
  was unchanged.
- The full `./quality.sh < /dev/null` stopped at preflight with "Native
  rust_scorer is required (quality.sh default) but was not found." This is a
  container environment gap. The full test suite was not run here; CI runs it.

<!-- vibe-quality-gate-skipped reason="full ./quality.sh fails preflight in this container: native rust_scorer binary absent; non-test stages run with --skip-tests --skip-discovery --skip-wasm and passed" -->

Not checked: what either production host has run since 18 December. The archive
cannot show a clean run, so no fleet behaviour is claimed.
