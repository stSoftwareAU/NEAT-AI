## Summary

Corrects the closing-evidence runbook in
`docs/archive/investigations/issue-4280-verification.md`, the last open part of
#4280. The code criteria were delivered by merged PRs #4286, #4289, #4291, #4336
and #4370. This PR changes documentation only.

The runbook told the operator to send the closing log "through the existing
archive mechanism" and then look for it in the production log archive. That can
never work. The archive is a failure triage queue: the downstream consumer's
publisher pushes a log only when a run fails, or as a `-degraded` file, and
triage deletes each log once it has been read. A clean fixed-release run, which
is exactly what the closing criterion needs, is never published. This PR:

- changes runbook steps 1, 3 and 4 (step 1 records the run launcher's PID) so
  the operator copies the complete run log from the host
  (`~/logs/node-<pid>.log`, or `node-<pid>.log.gz` once a later run has started;
  never the `node.log` symlink), and uses the archive only to spot a failing run
  after the fix. Removal commits are excluded, and the pushed log's release
  banner decides which release ran;
- raises the required release from 9.1.42 to 9.1.58 or a later JSR release whose
  published source contains #4370. JSR 9.1.57 does not contain it: it was built
  from `bb754d14` (#4346), the commit before #4370, even though the `v9.1.57`
  GitHub tag points at a later commit that does;
- records a recheck on 22 December, keeping the earlier 21 December snapshot as
  history.

Part of #4280: the closing GRQ-7 (or GRQ-16) production log still has to come
from a production run.

## Spec

### Intent and Rationale

- The deferral budget is spent and every code criterion is merged. A run that
  changes nothing is retried for ever, waiting for a log the archive will never
  receive. Fixing the runbook makes the one remaining external step achievable.
- The release floor moves past 9.1.57 because no JSR release contained #4370
  (bounded cleanup, focus selection, native squash and combined analysis) on 22
  December. #4346, #4370 and #4371 reached Develop within 45 seconds, all at
  `"version": "9.1.57"`. The Publish workflow published JSR 9.1.57 from the
  first of them (`bb754d14`, run 51031864348). It cancelled the run for #4370
  (51031945502) and skipped the publish step for #4371 (51032013685), because
  the version was already on JSR. The `v9.1.57` GitHub release tag resolved
  `Develop` later and points at `73908e8e`, which contains #4370, so the tag and
  the package differ. The consumer installs from JSR, so the runbook names the
  JSR package and requires checking its source before the run. #4359 changed
  docs only.

### Essential Design Decisions

- An empty archive is not counted as success. Triage deletes logs, so the tree
  says nothing either way. Only the path history shows that a failing run was
  published, and the record calls that circumstantial.
- A push to the archive after the release counts as a post-fix failure only if
  its log's runtime banner shows a JSR release verified to contain #4370 (9.1.58
  or later). A 9.1.57 push ran without #4370. Even then it is triaged for this
  issue's signature before it is called a recurrence, and it is never closing
  evidence.
- The private archive and consumer repositories are still not named in this
  public doc, as `test/docs/ArchiveDocsNoPrivateRepoSlugs.ts` requires.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@73908e8e9e73 — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified. This run listed the commits since the issue
  opened: PRs #4286, #4289, #4291, #4336, #4359 and #4370 (all for this issue)
  and #4371 (a test-directory fix). `INTENT.md` does not exist. Classification:
  **partially superseded**. Criteria 1–3 are met by those merged PRs, and this
  PR covers the remaining runbook.
- The failure-queue property comes from the consumer's own log-publishing helper
  and its triage runbook: "Every log in that repository is the tail of a failed
  run". It is also visible in the archive itself: every log-push subject among
  its 500 most recent commits carries a non-zero `status`.
- On 22 December the archive (`Develop@7b5fe244`) is empty. It has no GRQ-7 or
  GRQ-16 commit since 2026-12-18T18:47:23Z. The last pushes were from GRQ-16 at
  2026-12-16T22:35:14Z and GRQ-7 at 2026-12-14T15:15:25Z. The consumer pins
  `jsr:@stsoftware/neat-ai@9.1.56`, which does not contain #4370.
- JSR 9.1.57's `DataRecorderAnalysis.ts` and `DataRecorder.ts` (fetched from
  jsr.io on 22 December) match `bb754d14` apart from rewritten import
  specifiers. They contain no `raceBudget` and no `CLEANUP_DEADLINE_GRACE_MS`,
  both of which #4370 added. 9.1.57 was the newest JSR version that day.
- The full `./quality.sh` stops at preflight in this container because the
  native `rust_scorer` binary is not installed.

## Evidence

This change is documentation only, with no code or UI files.

```mermaid
flowchart LR
    R[Fixed-release run on GRQ-7 / GRQ-16] -->|fails| A[Production log archive<br/>failure triage queue]
    R -->|succeeds| H["Host log<br/>~/logs/node-PID.log (or .gz)"]
    H -->|operator copies| E[Closing evidence<br/>runbook steps 5-7]
    A -->|banner: JSR ≥ 9.1.58 with #4370| T[Triage for signature<br/>never closing evidence]
```

## Reproduction

- **symptom** — on a GPU-off host the discovery worker goes silent after
  `analyze harmful`, never answers its request, and teardown logs "their results
  are lost" / "could not be stopped" (GRQ-7, GRQ-16 logs quoted in the issue).
- **status** — `not-run` — reason: this PR changes no code. The fault's
  regression tests came with the merged PRs (#4289, #4336, #4370), and #4370's
  summary records its tests failing before its fix and passing after. On this
  head, `FallbackAnalysisWorkerDeadline.ts` and `AwaitedCleanupPendingReads.ts`
  pass (`ok | 6 passed | 0 failed`). Reproducing on a real host needs a
  production run on GRQ-7 or GRQ-16, which this container cannot do.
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
  and no `could not be stopped` line. — reviewer: missing — reason: external: an
  operator on GRQ-7 (or the no-GPU GRQ-16 accepted in the issue comments) must
  run the production runner on NEAT-AI 9.1.58 or a later JSR release whose
  published source contains #4370 (JSR 9.1.57 does not) and copy that run's
  complete host log (`~/logs/node-<pid>.log`, or `node-<pid>.log.gz` once a
  later run has started; never the `node.log` symlink). The production log
  archive never receives a clean run. Steps 1–7 of the runbook in
  `docs/archive/investigations/issue-4280-verification.md` cover the run and the
  checks. No JSR release containing #4370 existed on 22 December, so this
  container could not have produced the log even with host access.
- **unrequested** — the runbook rewrite, the 22 December archive recheck and
  this replaced summary — reviewer: unrequested — reason: workflow records that
  make the closing-evidence criterion collectable; they are not acceptance
  content in their own right.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — `docs/DOC_STYLE.md` rule 4 (claims match the facts): the
  recheck said an absent host file meant no failing run had been published,
  although triage deletes logs, and it said the archive shows only failing runs
  although it also receives `-degraded` files — evidence:
  `docs/archive/investigations/issue-4280-verification.md` (the "External
  remainder" paragraph and the 22 December recheck) — reason: fixed in this diff
- **violation** — `docs/DOC_STYLE.md` rule 4: step 4 said every commit the path
  queries return is a failing run after the fix. The queries also return triage
  removals, and a publish date does not show which release ran — evidence:
  `docs/archive/investigations/issue-4280-verification.md` (runbook step 4) —
  reason: fixed in this diff (the queries print the subject, removals are
  excluded, the runtime release banner decides, and degraded paths are named)
- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`. None of
  them labels a rule as enforced by review only. Checked: acronyms and themed
  terms (DOC_STYLE rules 1–2), NEAT vs NEAT-AI, Australian English, no private
  repository references (principle 11, `test/_privateRepoRefs.ts`), missing
  evidence named and absence not counted as success (principle 13), and the
  `log`-gated worker messages in runbook step 1.

## Test Plan

No tests were added or edited.

- `deno test --no-prompt --allow-read --allow-write --allow-env --allow-run test/docs/ArchiveDocsNoPrivateRepoSlugs.ts test/docs/LiveDocsNoPrivateGrqReference.ts test/scripts/FormatConsistency.ts < /dev/null`
  on the final doc: `ok | 17 passed | 0 failed`.
- `./quality.sh --skip-tests --skip-discovery --skip-wasm < /dev/null`: passed
  (format, lint, bash syntax, type check), and the tree was unchanged.
- The full `./quality.sh < /dev/null` failed at preflight with "Native
  rust_scorer is required (quality.sh default) but was not found." This is an
  environment gap. The full test suite was not run here; CI runs it.
- After the JSR 9.1.57 correction:
  `deno test --no-prompt --allow-read --allow-write --allow-env --allow-run test/docs/*.ts test/scripts/FormatConsistency.ts < /dev/null`
  gave `319 passed | 3 failed`. The 3 failures (`AgentsLoggingExample.ts`,
  `PerformanceTuningPublicApi.ts`, `TrainingDocsFacts.ts`) are
  `RustTrainDirError`: the native `libneat_ai_backpropagation` trainer is not
  installed in this container. They evolve or train creatures and do not read
  the two changed files.

<!-- vibe-quality-gate-skipped reason="full ./quality.sh fails preflight in this container: native rust_scorer binary absent; non-test stages run with --skip-tests --skip-discovery --skip-wasm and passed" -->

Not checked: what either production host has actually run since 18 December. The
archive cannot show a clean run, so no fleet behaviour is claimed.
