## Summary

Adds a dated recheck to
`docs/archive/investigations/issue-4280-verification.md`. Merged PRs #4286,
#4289, #4291, #4336 and #4370 already delivered every criterion of #4280 that
can be done in this repository. This PR adds the recheck record and repairs one
intermittent failure in the test fixture of the #4280 regression test (see "Test
fixture repair" below); it changes no production code. The new subsection
records:

- The downstream consumer now pins `jsr:@stsoftware/neat-ai@9.1.59` (its
  `Develop@9b5a317b`, committed `2026-12-22T14:29:51Z`). This is its first pin
  on a JSR release that contains #4370; the parent commit pinned 9.1.57.
- JSR 9.1.60 (published `2026-12-22T14:12:14Z` from `c455a756`) is the newest
  release and also contains `raceBudget` and `CLEANUP_DEADLINE_GRACE_MS`.
- The log archive (head `9746605f`) has had no GRQ-7 or GRQ-16 push since 9.1.58
  was published, under either the plain or the `-degraded` log name.
- The 88 tests in the ten #4280 regression files pass at `c455a756` and again on
  this head.
- The external remainder now waits only on an operator log from GRQ-7 or GRQ-16
  on 9.1.58 or later. This replaces the earlier note that it waited on the pin
  bump.

Part of #4280: the closing production log has to come from a production run.

## Spec

### Intent and Rationale

- The issue's deferral budget is spent, so this run answers from the data that
  exists. The one new fact since #4377 is the consumer's pin bump. Recording it
  narrows the remainder to a single operator action.

### Essential Design Decisions

- A source pin and an empty archive are still not counted as evidence of what a
  host ran. The closing criterion stays `missing`.
- The approved issue text is left as written.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@c455a75685da — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified. Classification: **partially superseded**. All
  the PRs raised for this issue are merged into `Develop`: #4286, #4289, #4291,
  #4336, #4359, #4370, #4372, #4374 and #4377. They deliver criteria 1–3, and
  `INTENT.md` does not exist. Only the external closing evidence remains.
- Checked at about 15:30 UTC on 22 December, through the GitHub contents and
  commits APIs and jsr.io:
  - consumer `deno.json` at `9b5a317b` pins 9.1.59, and at `c927fd9a` pinned
    9.1.57;
  - the published 9.1.59 and 9.1.60 sources each contain `raceBudget` and
    `CLEANUP_DEADLINE_GRACE_MS`;
  - archive path queries since `2026-12-22T11:49:44Z` returned `0` commits for
    each of the four GRQ-7/GRQ-16 log paths.
- The archive receives only failing or degraded runs, so the clean closing log
  can only come from a copy an operator takes on the host.

## Evidence

No production code and no UI files change. One test fixture changes (see below).
The regression tests that guard the fix came with the merged PRs and were re-run
on this head (see Test Plan).

### Test fixture repair

Test Coverage run 51098565210 at `4e1c51cd` failed in
`test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`, test
"finds a better squash on a deep layered creature", with
`AssertionError: native
analysis must have been refused`. An earlier repair
commit (`6953a4fb`) blamed a shared `.discovery/<creature uuid>` directory and
gave the fixture a private `baseDirectory`. That cause did not apply: CI sets
`DENO_TEST`, so each `DiscoverStructure` already gets a private directory. The
`baseDirectory` change is reverted.

The likely cause, inferred from the code and not reproduced on a loaded runner:
`runAnalysisLoop` races focus selection and the combined analysis against a real
`setTimeout` (`raceBudget`) of the remaining analysis budget plus grace. The
fixture's clock does not move before the first armed read, so a 5,000 ms budget
plus 2,000 ms grace is 7 s of real time. If focus selection on the deep creature
exceeds that, the loop answers without calling `analyzeParallel`, which leaves
`nativeAttempted` false with no `response.error`.

Fix, in
`test/ErrorGuidedStructuralEvolution/fixtures/FallbackAnalysisDeadlineWorker.ts`:
a creature supplied in the request now gets a 600,000 ms fake-clock budget
(`SUPPLIED_CREATURE_BUDGET_MS`), so the real-time race cannot fire first. The
settle-by-deadline assertion is kept against that deadline on the fake clock,
which advances 1 ms per read. The default-creature path is unchanged. The
`nativeAttempted` assertion messages now include the worker's
`[discovery-analysis]` trace lines and a separate `logLines` field (every other
log line, capped at 100). The analysis loop's own "focus selection still
running" and "native combined analysis still running" lines carry no
`[discovery-analysis]` prefix, so without `logLines` a recurrence would print an
empty trace and the cause could not be told apart.

```mermaid
flowchart LR
    F[Fix merged<br/>#4286–#4370] --> J[JSR 9.1.58+<br/>contains #4370]
    J --> P[Consumer pins 9.1.59<br/>2026-12-22 14:29 UTC]
    P --> O[Operator run on GRQ-7 / GRQ-16<br/>copy host log]
    O --> C[Closing evidence<br/>still missing]
```

## Reproduction

- **symptom** — on a GPU-off host the discovery worker goes silent after
  `analyze harmful`, never answers its request, and teardown logs "their results
  are lost" / "could not be stopped" (GRQ-7 and GRQ-16 logs quoted in the
  issue).
- **status** — `not-run` — reason: this PR changes no production code. The
  regression tests came with the merged PRs (#4289, #4336, #4370), whose
  summaries record each one failing before its fix and passing after. A
  reproduction on a real host needs a production run on GRQ-7 or GRQ-16, which
  this container cannot do.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (merged #4289). Its worker fixture and one assertion message change here (see
  "Test fixture repair"); the test passes at this head.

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
  post-release verification in production. The downstream consumer already pins
  9.1.59, which contains the fix. An operator on GRQ-7 (or the no-GPU GRQ-16
  accepted in the issue comments) must run the production runner on 9.1.58 or
  later and copy that run's complete host log. Steps 1–7 of the runbook in
  `docs/archive/investigations/issue-4280-verification.md` cover the run and the
  checks. The log archive never receives a clean run.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — The repository has no `CODING-STANDARDS.md`, so the reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`. None of
  them names a rule as enforced by review only. It checked:
  - no private repository slug (against the `test/_privateRepoRefs.ts` pattern);
  - that the internal references ("the 13:30 recheck above", "the 12:00
    recheck", "the runbook below") resolve;
  - that `raceBudget`, `CLEANUP_DEADLINE_GRACE_MS` and the ten test files exist;
  - that the missing evidence is not claimed as met;
  - Australian English and NEAT-AI terminology.

  Two of its optional points were applied: the qualifying release now reads
  "9.1.58 or later", matching the runbook, and "published or copied" was
  narrowed to what the archive queries show.

## Test Plan

No tests were added or removed. The worker fixture
`test/ErrorGuidedStructuralEvolution/fixtures/FallbackAnalysisDeadlineWorker.ts`
and the `nativeAttempted` assertion message in
`test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` change.

- `deno test -A` on the nine #4280 files under
  `test/ErrorGuidedStructuralEvolution/` plus
  `test/discovery/NeuronErrorImpactEstimator.ts`: `ok | 88 passed | 0 failed` at
  `c455a756`, and `ok | 88 passed | 0 failed` again on this head with the
  fixture repair.
- `deno test -A test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  run three times on this head: `ok | 3 passed | 0 failed` each time. The flake
  depends on runner load, so these runs do not prove it is gone.
- `deno test test/docs/ArchiveDocsNoPrivateRepoSlugs.ts test/scripts/FormatConsistency.ts`
  on the final record: `ok | 3 passed | 0 failed`. An earlier run that also
  included `test/docs/LiveDocsNoPrivateGrqReference.ts` gave 17 passed.
- `deno fmt --check docs/archive/investigations/issue-4280-verification.md`:
  passed.
- `./quality.sh --lint-only`: exit 0.

<!-- vibe-quality-gate-skipped reason="./quality.sh failed preflight: 'Native rust_scorer is required (quality.sh default) but was not found.' The binary and its NEAT-AI-scorer checkout are not in this container. The change is documentation plus one test fixture; ./quality.sh --lint-only passed, and the targeted tests above were run instead." -->

Not checked: the full `./quality.sh` test stage (see the note above), and live
production behaviour on any host.
