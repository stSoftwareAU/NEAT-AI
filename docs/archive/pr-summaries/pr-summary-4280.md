## Summary

A discovery past its analysis deadline now answers its request even when an
awaited step never settles. Before this change, five waits in the discovery path
had no JavaScript-side bound. Each now ends at the analysis deadline plus grace:

- **Focus selection** (`selectNeuronsWeightedByError`, native focus ranking).
  `runAnalysisLoop` now races it. On timeout it logs a
  `focus selection still running` WARN, and the first pass reports
  `analysisOutcome: "analysis-timeout"`.
- **Native combined analysis** (`ensureRustCombinedAnalysis`). Raced the same
  way, with a `native combined analysis still running` WARN; the result reports
  `stalled`.
- **Native-path squash analysis.** It now receives the analysis deadline and is
  raced, with a `squash analysis still running` WARN. The native candidates
  already mapped for that chunk are kept. When the squash stops itself at that
  deadline before the race fires, it reports the cut through a new
  `onDeadlineCut` callback (fed by `onDeadlineSkip` in
  `runTracedNeuronAnalysis`). On the first pass the result then reports
  `analysis-timeout`, not `completed`. Behaviour change: before this PR the
  native-path squash had no deadline and ran to its end, so a squash past the
  deadline now answers without the cut neurons' squash candidates, and says so.
- **Awaited cleanup** (`NEAT_DISCOVERY_AWAIT_CLEANUP=1`, which GRQ sets in
  production). `DataRecorder.runCleanup` waits at most until
  `max(analysis deadline, cleanup start) + CLEANUP_DEADLINE_GRACE_MS` (2,000
  ms). After that it returns the result with a `cleanup still running` WARN and
  cleanup carries on in the background. If cleanup is still draining reads at
  that point, the GRQ #4609 result-checkpoint barrier is released too.
- **Error path in `recordFiles`.** It now uses the same bounded `runCleanup`.

The four races (the three above plus the existing fallback-analysis race) share
one helper, `raceBudget`, with budgets from `analysisRaceBudgetMs`.

Part of #4280: the closing GRQ-7 production log has to come from a production
run.

## Spec

### Intent and Rationale

- The GRQ logs show a worker that went quiet with record reads or no native call
  open, and never answered. Every await between analysis start and the answer
  could hold the request. This PR bounds each such await in JavaScript rather
  than trusting the callee to honour a deadline it was handed.
- The bound is on the **wait**, never on the work. JavaScript cannot cancel
  native work, and releasing the creature or native library under a running read
  is unsafe. Abandoned work therefore stays tracked by `withDataResources` or
  `combinedAnalysisTail`, and the bounded cleanup drains it in the background.

### Essential Design Decisions

- The native-path squash and combined analyses are raced against the
  **analysis** deadline plus grace, not the per-chunk cap. The native call
  already stops at the per-chunk deadline, so racing at the same instant would
  clip a well-behaved return. Forwarding the chunk deadline to squash would also
  stop it at once on GPU hosts.
- A squash that the deadline stops returns a shorter list, so it reports the cut
  rather than leaving the caller to infer it. `runAnalysisLoop` maps that to
  `analysis-timeout` on the first pass, matching its rule that `completed` is
  only for a loop that reached its normal end. Later passes are best-effort, as
  for the other deadline cuts.
- The cleanup barrier is released early only while `isDrainingForCleanup()` is
  true (nothing removed yet). Accepted cost: if the abandoned reads settle
  later, the background removal can delete a `worker-result-checkpoint.json`
  written after the release. The result was already returned on the wire. This
  is documented in `docs/DISCOVERY_ARCHITECTURE.md`.
- In the default (non-awaited) mode, the `recordFiles` error path now rethrows
  while cleanup runs in the background, as the success path already returns.
  This is recorded in `CHANGELOG.md`.

### Undiscoverable Facts

- Worker record, first line: "Intent revalidation: unverified — reviewed
  Develop@b82d7a83e443 — since 2026-12-15T03:06:16Z (issue opened)". The
  worker's check was unverified. The previous run on this branch listed the
  commits to `DataRecorderAnalysis.ts`, `DiscoverStructureAnalysis.ts`,
  `DataRecorder.ts` and `INTENT.md` with `gh api …/commits?path=`. The only hits
  were this issue's own merged PRs (#4286, #4289); `INTENT.md` does not exist.
  Classification: **partially superseded**. Criteria 1 and 3, and the estimator
  fix from the comments, are already met by merged PRs #4286, #4289, #4291 and
  #4336. This PR delivers the remaining "always answers" bound.
- The full `./quality.sh` cannot run in this container: its preflight requires
  the native `rust_scorer` binary, which is absent.

## Evidence

```mermaid
sequenceDiagram
    participant L as runAnalysisLoop
    participant DS as DiscoverStructure
    participant DR as DataRecorder.runCleanup
    participant WP as WorkerProcessor
    L->>DS: focus selection (raced: deadline + grace)
    L->>DS: native combined analysis (raced)
    L->>DS: squash analysis (deadline forwarded + raced)
    L-->>DR: result (partial, or analysis-timeout / stalled)
    DR->>DS: cleanUp() drains reads
    Note over DR: wait bounded at max(deadline, start) + 2 s
    DR-->>WP: DiscoverResult (barrier released if still draining)
    WP->>WP: write checkpoint, answer request
```

Backend change only; no UI files are touched.

## Reproduction

- **symptom** — on a GPU-off host the discovery worker goes silent after
  `analyze harmful`, never answers its request, and teardown logs "their results
  are lost" / "could not be stopped" (GRQ-7, GRQ-16 logs quoted in the issue).
- **status** — `verified` — the regression test was observed failing against the
  unfixed code and passing after the fix. On this head, `src/` was reverted to
  `origin/Develop` and the two test files below were run: all six regression
  tests failed (five on their watchdog, for example "recordDirectory never
  answered while native focus ranking was pending"; the deadline-cut squash test
  with `completed` instead of `analysis-timeout`). The two controls passed. With
  the fix restored, all eight pass.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts::recordDirectory answers when native focus ranking never settles past the analysis deadline`
  (also the other two cases in that file, and the four regression cases in
  `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts`, including
  `runAnalysisLoop reports analysis-timeout when the native-path squash analysis stops itself at the deadline`)

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Find what the worker is doing when it goes silent. At minimum, log
  entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts`
  (merged #4286/#4289),
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` — reviewer:
  met
- **met** — A discovery past its analysis deadline always answers its request,
  with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts::runAnalysisLoop`,
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorder.ts::runCleanup`,
  `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts::runAnalysisLoop reports analysis-timeout when the native-path squash analysis stops itself at the deadline`,
  `test/ErrorGuidedStructuralEvolution/FocusSelectionDeadline.ts`,
  `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts`,
  `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts` —
  reviewer: met (re-reviewed after the native-path squash deadline-cut fix)
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`
  (merged #4289) — reviewer: met
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  the production GRQ runner on GRQ-7 (or the no-GPU GRQ-16 accepted in the issue
  comments) must run a NEAT-AI release containing this change and upload its
  log; the runbook is in
  `docs/archive/investigations/issue-4280-verification.md`.
- **unrequested** — the default-mode (`NEAT_DISCOVERY_AWAIT_CLEANUP` unset)
  `recordFiles` error path no longer waits for cleanup before it rethrows —
  reviewer: unrequested — reason: the error path now goes through the bounded
  `runCleanup`, which follows `shouldAwaitCleanup()` like the success path. The
  original error is still rethrown, and a cleanup failure is still logged.
- **unrequested** — the existing fallback-analysis race is refactored onto the
  shared `raceBudget` helper — reviewer: unrequested — reason: one race helper
  for all four races; no behaviour change for the fallback path.
- **unrequested** — `docs/archive/handover/issue-4280.md` and this summary —
  reviewer: unrequested — reason: workflow records, not part of the fix.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — `AGENTS.md` §Testing (no timing APIs in test files): the new
  focus-selection test set its deadline from `Date.now()` — evidence:
  `test/ErrorGuidedStructuralEvolution/FocusSelectionDeadline.ts:108` — reason:
  fixed in this diff (it uses the injected fixed clock `now: () => 1_000`)
- **violation** — `docs/DOC_STYLE.md` rule 4 (claims match the code): the
  verification record said stuck native work no longer held the response while
  the native combined analysis was not yet raced — evidence:
  `docs/archive/investigations/issue-4280-verification.md:5` — reason: fixed in
  this diff (the combined analysis is now raced, and the record names exactly
  what is bounded)
- **violation** — `AGENTS.md` §Testing ("Asserting that a specific internal
  method was called"): the native combined analysis test counted calls to the
  stubbed squash method — evidence:
  `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts:266` (before
  this fix) — reason: fixed in this diff (the counter and its hook are gone; the
  test asserts the `stalled` outcome, the WARN, and no candidates for the
  abandoned chunk)
- **clean** — The repository has no `CODING-STANDARDS.md`. The reviewer used
  `AGENTS.md`, `docs/ENGINEERING_PRINCIPLES.md` and `docs/DOC_STYLE.md`. Rules
  checked, all enforced by review only:
  - logging only through `getLogger()`, no `@std/log`
  - `Date.now()` in `src/` only for deadlines and elapsed time, and none in the
    new tests
  - no `Deno.env.set` in tests (the environment is injected)
  - tests describe behaviour, not implementation
  - no TypeScript fallback for core-owned operations
  - Australian English and NEAT/NEAT-AI usage
  - neuron UUID, creature UUID, semantic-version and synapse-identity invariants
    untouched
  - abandoned promises have their rejections logged; none is swallowed

## Test Plan

- `test/ErrorGuidedStructuralEvolution/FocusSelectionDeadline.ts` (new):
  - never-settling selection answers with `analysis-timeout` and the WARN;
  - a selection that settles completes with no WARN (control);
  - a selection that rejects before the deadline still rejects the loop;
  - a retry pass whose selection never settles still answers.
- `test/ErrorGuidedStructuralEvolution/NativeAnalysisDeadline.ts` (new):
  - a never-settling native squash answers `stalled` with the WARN and keeps the
    mapped native candidate;
  - a squash that settles gives no WARN and `completed` (control);
  - a squash that rejects early still rejects the loop;
  - a never-settling native combined analysis answers `stalled` with the WARN,
    and the result carries no candidates for the abandoned chunk;
  - the real squash analysis, whose record read settles after the analysis
    deadline but inside the grace, answers `analysis-timeout` (not `completed`),
    with no race WARN and the mapped native candidate kept.
- `test/ErrorGuidedStructuralEvolution/AwaitedCleanupPendingReads.ts` (new), all
  through the public `recordDirectory` with awaited cleanup:
  - a read left pending during cleanup still answers;
  - the error path rejects with the original error. Two focus neurons share a
    chunk: every `hidden-1` read fails, so the squash analysis rejects whatever
    the read order, and every `hidden-2` read is held open. The failure waits
    until both `hidden-2` reads are held, so the harmful-neuron analysis is
    always still pending when cleanup starts (positive control
    `heldReads >= 2`);
  - native focus ranking that never settles answers `analysis-timeout`, with a
    `rankCalls > 0` positive control.
- `test/ErrorGuidedStructuralEvolution/DiscoveryCleanupReporting.ts`:
  - two cases added; no existing assertion changed;
  - the barrier is released while cleanup is still draining, and kept once
    removal has started.
- Red before each fix: every never-settling case hit its own watchdog against
  the code before its fix ("runAnalysisLoop never answered", "recordDirectory
  never answered …"). The controls passed both before and after.
- Results on the final head:
  - The two changed test files, alone: `AwaitedCleanupPendingReads.ts` 3/3
    passed in three runs in a row; `NativeAnalysisDeadline.ts` 5/5 passed. Six
    copies of `AwaitedCleanupPendingReads.ts` run together under `--parallel`
    passed 18/18. This is the order-dependence check for the error-path case,
    which the verifier saw fail 2 times in 9.
  - `deno test -A --parallel` over `test/ErrorGuidedStructuralEvolution/*.ts`,
    `test/discovery/*.ts`, `test/creature/NeuronUuidStability.ts` and
    `test/creature/SemanticVersionStability.ts`: two runs gave
    `1042 passed | 2 failed` and `1040 passed | 4 failed`, with 35 ignored.
  - Every failure was in an untouched file (`AnalysisCacheRelease.ts`,
    `AnalysisLoopHeapGuard.ts`, `DiscoverAnalysisChunking.ts`,
    `DiscoverAnalysisPerChunkTimeout.ts`, `DiscoverAnalysisStallWarmup.ts`), and
    each passes alone. The log shows the existing shared `.discovery/<uuid>`
    flake (#4367, #4369): writes into `.discovery/ec18d5a8…` fail with
    `No such file or directory` because another file's cleanup removed it. The
    base branch shows the same rate: two runs of the same files on
    `origin/Develop` gave `1029 passed | 1 failed` and `1026 passed | 4 failed`,
    in the same family of files.
  - `./quality.sh --skip-tests` (format, lint, type-check, WASM sync) exited 0.
- The two new `runAnalysisLoop` test files use file-unique creature uuids, so
  they do not share a `.discovery/<uuid>` directory with other files under
  `--parallel`.

<!-- vibe-quality-gate-skipped reason="./quality.sh preflight exits 1 in this container because the native rust_scorer binary is absent (environment fault, not this change); --skip-tests stages passed and the affected test directories were run in parallel instead" -->

Not checked:

- the fallback (native-analysis-unavailable) path's own deadline reporting:
  there, a squash or harmful-neuron analysis that stops itself at the deadline
  (deadline forwarded since #4289) gives `native-analysis-unavailable`, not
  `analysis-timeout`. That is not `completed`, but it does not name the cut. The
  spec reviewer raised this as a concern; it predates this change and is not
  changed here;

- the full test suite, because the gate cannot run here;
- live production behaviour;
- whether a JavaScript race helps when the event loop itself is blocked by a
  synchronous stretch. The merged #4336 removed the known exponential walk, but
  a race cannot fire on a blocked thread.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
