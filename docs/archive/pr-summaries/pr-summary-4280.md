# PR Summary — Issue #4280

## Summary

When native analysis is unavailable (GPU off), discovery takes the
`runParallelAnalysis` fallback branch in `runAnalysisLoop`. That branch was
raced only against `perChunkMaxMs + grace`, which is 121 s by default, and was
not raced at all when `perChunkMaxMs` is `0`. The analysis deadline never capped
it, so a slow squash or harmful-neuron analysis could keep the discovery from
answering long after its deadline. On GRQ-7, retry 3 of `f8fb5a23` began with
14.8 s of budget left, and the 121 s timer could never fire before teardown.

This PR makes three changes:

- **Deadline-capped race.** The race budget is now the earlier of the per-chunk
  cap and the remaining analysis deadline (`analysisRaceBudgetMs`), and it
  applies even when `perChunkMaxMs` is `0`.
- **Per-neuron deadline in the fallback path.** The same deadline is passed to
  the squash and harmful-neuron analyses. Each neuron checks it before loading
  its records and again before computing, so work abandoned by the race stops at
  the next neuron.
- **Per-neuron logging.** Each neuron logs
  `[discovery-analysis] … phase=entered` and `phase=exited outcome=…` lines,
  matching `[discovery-native]`, so the next GRQ-7 log shows which neuron and
  which stage a silent discovery was on.

Two Definition-of-done items stay open: the closing GRQ-7 log, and the remaining
bound on an in-flight neuron (see Acceptance Criteria). Part of #4280.

## Spec

### Intent and Rationale

- In the GRQ-7 log, the `aborted mid-flight` line never appears, although the
  discoveries outlived their budget. The race timer was the only thing that
  could answer for a stuck fallback analysis, and it was sized to the per-chunk
  cap (121 s) rather than to the time actually left. Capping it at the analysis
  deadline is the smallest change that makes the discovery answer by the
  deadline.
- Racing alone leaves the abandoned analysis running. `cleanUp()` drains pending
  data operations before it releases the creature and Parquet files (#4126), so
  each neuron now checks the deadline and yields to the event loop first. The
  leftover work then stops at the next neuron instead of running on.

### Essential Design Decisions

- `analysisRaceBudgetMs` in `DataRecorderAnalysis.ts` is the only place the race
  budget is computed. It returns `0` (no race) only when neither the per-chunk
  cap nor a finite deadline applies, and it is floored at `1` ms so a deadline
  that has already expired still fires at once.
- The capped deadline is forwarded only in the fallback path
  (`runParallelAnalysis`). The GPU path's squash call is unchanged: forwarding
  the chunk deadline there would skip squash analysis after a slow native chunk.
  That path still has `DiscoverStructure`'s own analysis-timeout check, which
  now runs per neuron.
- The per-neuron log lines appear only when discovery logging is enabled, like
  the existing `analyze squashes` / `analyze harmful neurons` lines, so default
  runs stay quiet. That includes the `outcome=error` exit line, which is logged
  at warn: both the squash and the harmful-neuron traces check `loggingEnabled`
  before they log, because `logDiscovery` would otherwise let a warn through
  with discovery logging off.
- `cleanUp()` still drains abandoned work before releasing resources, which
  #4126 requires. A native read in flight cannot be cancelled, so it can still
  hold cleanup, and through it the result checkpoint write, for up to
  `DISCOVERY_CLEANUP_WAIT_MS` (60 s).

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@f782cdfc089d — since
  2026-12-15T03:06:16Z (issue opened). The worker's check was unverified, so I
  ran
  `gh api "repos/stSoftwareAU/NEAT-AI/commits?sha=Develop&since=2026-12-15T03:06:16Z&path=…"`
  for `DataRecorderAnalysis.ts`, `DiscoverStructureAnalysis.ts` and `INTENT.md`.
  It returned no commits, and the repo has no `INTENT.md`. Classification:
  **actionable**.
- The default `discoveryAnalysisPerChunkMaxMs` is 120 000 ms and the default
  grace is 1 000 ms, so the old race fired at 121 s, after GRQ's teardown.
- This host has no `rust_scorer` or `libneat_ai_backpropagation`. To run the
  gate, I built both from `stSoftwareAU/NEAT-AI-scorer` and
  `stSoftwareAU/NEAT-AI-Backpropagation` (Develop) in a scratch directory and
  passed them in with `--rust-scorer-bin` and `NEAT_AI_BACKPROP_LIB_PATH`.

## Evidence

```mermaid
flowchart TD
    C[chunk, native analysis unavailable] --> B["budget = analysisRaceBudgetMs(perChunkMaxMs, grace, deadline - now)"]
    B --> R{race}
    R -- analysis settles --> A[accumulate results]
    R -- budget fires --> T["log 'aborted mid-flight (analysis deadline reached …)'; analysisStalled"] --> Ans[discovery answers with partial results]
    C --> P["runParallelAnalysis forwards min(chunk deadline, analysis deadline)"]
    P --> N["per neuron: entered → yield → deadline? → load → deadline? → compute → exited"]
    N -- past deadline --> S["outcome=skipped-deadline; abandoned work drains"]
```

- Full gate: `./quality.sh --rust-scorer-bin=<built rust_scorer>` with
  `NEAT_AI_BACKPROP_LIB_PATH=<built cdylib>` ran before the review changes to
  `NeuronAnalysisDeadline.ts` (test-only). Exit 0, and the test stage reported
  `ok | 9826 passed (2 steps) | 0 failed | 45 ignored (11m38s)`.
- Targeted suites on the head: `DiscoverAnalysisPerChunkTimeout.ts`,
  `NeuronAnalysisDeadline.ts`, `AnalyzeParallelSerialised.ts`,
  `DiscoverAnalysisChunking.ts`, `AnalysisCacheRelease.ts`,
  `DiscoverAnalysisStallWarmup.ts`, `AnalysisLoopHeapGuard.ts`,
  `DiscoverSquashAnalysis.ts` and `WasmCompileFailureRecovery.ts` all passed.
- After the logging-gate fix, `NeuronAnalysisDeadline.ts`,
  `DiscoverAnalysisPerChunkTimeout.ts` and `DiscoverSquashAnalysis.ts` passed
  (33 tests). After the review changes to `NeuronAnalysisDeadline.ts`, it passed
  again (9 tests), and with `DiscoverAnalysisPerChunkTimeout.ts` and
  `DiscoverSquashAnalysis.ts` 25 tests passed. An ad-hoc `deno test --parallel`
  over every file in `test/ErrorGuidedStructuralEvolution/` failed one or two
  different tests per run. Each failure came from tests sharing a
  `.discovery/<creature-uuid>` directory, for example
  `NotFound … selected_indices.json`. The same command on `origin/Develop`
  failed in 2 of 3 runs, so the flake is not from this branch. Each failing file
  passes when run on its own.

## Reproduction

- **symptom** — on a GPU-off host, a discovery whose squash or harmful-neuron
  analysis outlasts its deadline never answers. No `aborted mid-flight` line is
  logged, and the worker is terminated at teardown with "their results are
  lost".
- **status** — `partial` — reason: the regression test was observed failing
  (`error: Promise resolution is still pending but the event loop has already
  resolved.`)
  with the race budget put back to the base rule
  (`perChunkMaxMs > 0 ? perChunkMaxMs + grace : 0`) in the head code, and the
  forwarding test was observed failing (`-   2 / +   0` reads) with the
  forwarded deadline removed. It was not run on the unchanged base files,
  because the test file imports the new `analysisRaceBudgetMs` export. The GRQ-7
  cause itself, a synchronous stretch or a pending promise, was not reproduced;
  a stalled Parquet read stands in for the slow neuron.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts::runAnalysisLoop answers by the analysis deadline when native analysis is unavailable and a neuron's squash/harmful analysis outlasts it (Issue #4280)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — Find what the worker is doing when it goes silent. At minimum,
  log entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts`,
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts::squash analysis - without a chunk deadline each neuron is analysed and logs its outcome`
  — reviewer: partial — reason: the "at minimum" logging is in place, but the
  root cause (a synchronous `findCandidateSquash`, a promise that never settles,
  or blocked FFI callbacks) is not identified; that needs a GRQ-7 run on a
  release with this change, read for the last
  `[discovery-analysis] …
  phase=entered` line with no matching `exited`.
- **partial** — A discovery past its analysis deadline always answers its
  request, with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`
  (`analysisRaceBudgetMs`, the fallback race, and the deadline forwarded in
  `runParallelAnalysis`),
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts::runAnalysisLoop answers by the analysis deadline when native analysis is unavailable and a neuron's squash/harmful analysis outlasts it (Issue #4280)`
  — reviewer: partial — reason: one neuron's synchronous compute
  (`findCandidateSquash` or the harmful loop) is still not interruptible, so the
  race timer fires only once it returns, and that synchronous stretch is the
  issue's own leading hypothesis. A native read in flight cannot be cancelled
  either, so it can hold `cleanUp()`, and the result checkpoint write behind it,
  for up to 60 s.
- **partial** — Regression test: run the analysis with native analysis
  unavailable and one focus neuron whose squash / harmful analysis outlasts the
  deadline. Assert that the request settles by the deadline plus its grace
  period, and that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts::runAnalysisLoop answers by the analysis deadline when native analysis is unavailable and a neuron's squash/harmful analysis outlasts it (Issue #4280)`,
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts::runAnalysisLoop forwards the analysis deadline to the fallback squash and harmful-neuron analyses so a neuron past it is skipped before its read (Issue #4280)`
  — reviewer: partial — reason: the slow part is a stalled async Parquet read,
  not a squash/harmful compute that outlasts the deadline, so the synchronous
  case is untested. The test asserts `analysisStalled`, not that the loop
  settled by the deadline plus grace (a fake clock could do that without timing
  APIs). No Worker is involved: it tests `runAnalysisLoop`, and clean
  termination is shown only by `cleanUp()` settling once the stalled read is
  released.
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  needs a NEAT-AI release with this change, run on nigel@GRQ-7
  (`NEAT_AI_DISCOVERY_GPU=off`), with that log quoted on the issue.
- **unrequested** — the abort line now reads
  `aborted mid-flight after X
  (analysis exceeded per-chunk budget …)` or
  `(analysis deadline reached, +
  grace …)` instead of
  `(Rust FFI exceeded per-chunk budget …)` — reviewer: unrequested — reason:
  this branch runs only when native analysis is unavailable, so "Rust FFI" was
  false there, and the new deadline case needed its own reason.
- **unrequested** — `perfStats.analysisStalled` is now also set when the
  analysis deadline fires the race, not only when the stall guard does —
  reviewer: unrequested — reason: the loop reports a deadline abort through the
  same flag its callers already read for a stalled chunk.
- **unrequested** — the race timer is cleared in a `finally`, so it is also
  cleared when the analysis rejects — reviewer: unrequested — reason: the timer
  can now be the whole remaining deadline (minutes, not 121 s), so leaving it
  running after a rejection would keep a long-lived timer per chunk.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Principle 1/2 (behaviour without a test that fails without
  it): the deadline forwarding at its call sites had no loop-level test, and the
  native-branch call site changed the GPU path. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts:790`
  — reason: fixed in this diff. The native-branch forwarding was reverted, and
  the forwarding test now fails (`-   2 / +   0` reads) when the forwarded
  deadline is removed.
- **clean** — Repo standards are `AGENTS.md` and
  `docs/ENGINEERING_PRINCIPLES.md`; neither marks any rule as enforced by review
  only. The reviewer found these compliant:
  - logging goes through `getLogger()` / the injected `log`, with no `console.*`
    and no `@std/log`;
  - no timing APIs and no `Deno.env.set` in tests;
  - log lines carry wire UUIDs only;
  - the creature UUID and semantic-version invariants are untouched;
  - no new TypeScript fallback (principle 7);
  - Australian English;
  - existing test expectations are unchanged (the harness options default to the
    old behaviour).

  Two optional points were also fixed: the zero-grace expired-deadline case now
  returns a 1 ms budget, and the deadline test's window was widened to 250 ms.

## Test Plan

- Added `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`:
  - squash and harmful-neuron analyses with a chunk deadline already past skip
    every neuron before its read: no candidates are returned and each neuron
    logs `outcome=skipped-deadline stage=before-load`;
  - positive controls with no deadline assert the returned results and the
    logged outcome: the squash analysis returns a `BENT_IDENTITY` candidate for
    each of `hidden-a` and `hidden-b` and logs `outcome=candidate`, and the
    harmful-neuron analysis returns nothing and logs `outcome=none` for both;
  - through `analyzeSelectedNeuronsSquashes` and
    `analyzeSelectedNeuronsForHarmfulRemoval`, a deadline that is in the future
    when the analysis starts and passes while the injected external record
    reader is loading (the test controls `Date.now`) yields no candidate and
    logs `outcome=skipped-deadline stage=after-load`. Both tests failed with the
    after-load check removed from `runTracedNeuronAnalysis`;
  - `runTracedNeuronAnalysis` rejects and logs `outcome=error` when compute
    throws;
  - with discovery logging off, a squash or harmful-neuron analysis whose record
    load throws logs no `[discovery-analysis]` line. The squash case failed (it
    logged the `outcome=error` warn) with the squash trace's `loggingEnabled`
    check removed.
  - The tests assert returned results and logged diagnostics only. They do not
    count record reads or compute callbacks, so an implementation that batches
    or reuses reads still passes (review of #4286).
- Extended
  `test/ErrorGuidedStructuralEvolution/DiscoverAnalysisPerChunkTimeout.ts`. The
  harness gains `getTimeoutTS`, `readDiscoveryRecords` and `beforeCleanUp`
  options whose defaults reproduce the old behaviour. No existing test's
  assertions or expectations were changed or removed. New tests:
  - the deadline answer test: real fallback driver, `perChunkMaxMs: 0`, one
    focus neuron, a stalled read. It asserts `analysisStalled` and that the read
    was reached before the loop returned, and `cleanUp()` settles after the read
    is released.
  - the forwarding test: an analysis deadline already past. It asserts 0 reads
    and no stall. It failed with 2 reads when the forwarded deadline was
    removed.
  - the `analysisRaceBudgetMs` table, with literal expectations including the
    `(120_000, 1_000, 14_800) → 15_800` GRQ-7 case and the zero-grace floor.
- Runs:
  - the full `./quality.sh` (with the built native libraries) exited 0 with 9826
    passed and 0 failed, before the review changes to
    `NeuronAnalysisDeadline.ts`;
  - after those changes, `NeuronAnalysisDeadline.ts` passed (9 tests) with
    `deno fmt`, `deno lint` and `deno check` clean.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
