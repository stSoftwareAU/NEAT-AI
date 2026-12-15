## Summary

This change closes the last gap in deadline coverage for squash analysis when
native analysis is unavailable. PR #4289 added deadline checks while records are
prepared and before each candidate squash function. One candidate's scoring
pass, in `calculateSquashErrorFromRaw`, still ran over every record with no
check, so it could run past the chunk deadline and hold the thread.

`calculateSquashErrorFromRaw` now checks the deadline every 1,024 records and
returns `undefined` once past. When that happens, `findCandidateSquash` discards
the partial result and returns `undefined`.

The GRQ-7 closing log needs a release. Part of #4280.

## Spec

### Intent and Rationale

- A JavaScript timer cannot interrupt synchronous code on its own thread, so the
  race timer in `DataRecorderAnalysis.ts` cannot fire while a long pass is
  running. Only the pass itself can stop at the deadline.
- The pass checks the deadline every 1,024 records, using the same
  `DEADLINE_CHECK_INTERVAL_RECORDS` constant as the other checks in the module.
  Checking on every record would cost a `Date.now()` call per record on the hot
  path.

### Essential Design Decisions

- `calculateSquashErrorFromRaw` has TypeScript overloads. A three-argument call
  still returns `number`, so the existing test and
  `bench/DiscoverSquashAnalysis_bench.ts` are unchanged. A call that passes a
  deadline returns `number | undefined`.
- The old check before each candidate is gone. The pass now checks at record 0,
  which does the same job. The only input where this differs is an empty record
  set, where no candidate swap can happen anyway.
- The baseline `calculateSquashError` pass, one per neuron, has no check of its
  own. It does only arithmetic and calls no squash function, and the #4286/#4289
  race timer still covers it.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@b98b87b17c68 — since
  2026-12-15T03:06:16Z (issue opened). The worker could not verify this, so I
  listed the commits myself with
  `gh api "repos/stSoftwareAU/NEAT-AI/commits?sha=Develop&since=…&path=…"`:
  - `DataRecorderAnalysis.ts`: only `2118181bbe` (#4286).
  - `DiscoverStructureAnalysis.ts`: `2118181bbe` (#4286) and `b98b87b17c`
    (#4289).
  - `INTENT.md`: no commits.

  Classification: **partially superseded**. #4286 and #4289, this issue's own
  merged PRs, delivered the trace, the deadline-bounded race and the Worker
  regression test. This PR does the remaining in-pass bound.
- The native `rust_scorer` and `libneat_ai_backpropagation` are not installed in
  this sandbox, so the full `./quality.sh` stops at its preflight.

## Evidence

This is a backend-only change. The tests below drive the real
`findCandidateSquash` and `calculateSquashErrorFromRaw`. Synchronous work is
modelled on a fake clock: a stubbed `TANH.prototype.squash` advances it by 1 ms
per call.

```mermaid
flowchart LR
    P["prepare records<br/>(check every 1,024)"] -->|past| U[undefined]
    P --> C["for each candidate squash"]
    C --> S["calculateSquashErrorFromRaw<br/>check every 1,024 records"]
    S -->|past| U
    S --> C
    C --> R[best candidate / none]
```

## Reproduction

- **symptom** — on a GPU-off host, the discovery worker went quiet partway
  through analysis with no native call open. It never answered its request and
  was terminated at teardown with "their results are lost".
- **status** — `partial` — reason: the remaining overrun, where one candidate's
  scoring pass runs past the deadline, was reproduced red then green. With
  `DiscoverSquashAnalysis.ts` restored from `origin/Develop` and the tests run
  with `--no-check`, the `findCandidateSquash` test failed with
  `overran by 15000 ms`. The `calculateSquashErrorFromRaw` test returned `1`
  where it expected `undefined`. Both pass on the head. The silence seen in the
  field was not reproduced, and it is still unproven that synchronous compute
  caused it on GRQ-7.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts::findCandidateSquash - a deadline passing inside one candidate squash's scoring pass stops that pass at the deadline (Issue #4280)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — Find what the worker is doing when it goes silent. At minimum,
  log entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts` (from
  #4286/#4289) — reviewer: met — reason: external: the "at minimum" logging is
  in place, and the reviewer judged it met. Finding what the worker actually
  does still needs a GRQ-7 run on a release with these changes
  (`NEAT_AI_DISCOVERY_GPU=off`, discovery logging on). That log is then read for
  the last `[discovery-analysis] … phase=entered` line with no matching
  `exited`.
- **met** — A discovery past its analysis deadline always answers its request,
  with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoverSquashAnalysis.ts`
  (the in-pass check added here), the race and preparation checks from
  #4286/#4289, and
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts::findCandidateSquash - a deadline passing inside one candidate squash's scoring pass stops that pass at the deadline (Issue #4280)`
  — reviewer: met
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` (from
  #4289), plus the two unit tests added here — reviewer: met
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  this needs a NEAT-AI release with these changes, run on nigel@GRQ-7
  (`NEAT_AI_DISCOVERY_GPU=off`), and that log quoted on the issue by whoever
  triages GRQ-7's logs.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — the "no timing APIs in unit tests" rule (`AGENTS.md`
  §Testing). The new scoring-pass test called a stubbed `Date.now()` inside its
  injected deadline check. — evidence:
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts:631` — reason:
  fixed in this diff. The check now reads the fake clock (`clock > deadline`)
  and the `Date.now` stub is removed.
- **clean** — reviewed against `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`.
  The repository has no `CODING-STANDARDS.md`. The reviewer checked these areas
  and found no violation:
  - the overloads and their default, which keeps three-argument callers on
    `number`
  - the `undefined` path, where `clearArrays()` runs
  - the constant now declared before its first use
  - the updated TSDoc

  It also checked these review-enforced rules: what-not-how tests, no `Deno.env`
  mutation, Australian English, no TS fallback for a core-owned operation,
  logging through `getLogger()`, no forbidden date/log dependencies, the UUID
  and `semanticVersion` invariants, and stubs restored in `finally`.

  The Spec reviewer separately noted that a `<= 1_024` bound pinned the check
  interval. That is also fixed in this diff: the test now asserts an overrun
  below 5,000 ms, the same shape as its sibling test.

## Test Plan

- `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`, new test
  `findCandidateSquash - a deadline passing inside one candidate squash's scoring pass stops that pass at the deadline (Issue #4280)`:
  - Record preparation (`IDENTITY`) does not advance the fake clock. Each `TANH`
    squash call advances it by 1 ms.
  - With a deadline 5,000 ms out, it asserts the result is `undefined` and the
    overrun is below 5,000 ms. The full pass would overrun by 15,000 ms.
  - Control: with no deadline, the whole `TANH` pass runs and the result is a
    `hidden-a` candidate.
- `test/ErrorGuidedStructuralEvolution/DiscoverSquashAnalysis.ts`, new test
  `calculateSquashErrorFromRaw - a deadline passing during the pass returns undefined (Issue #4280)`:
  - The deadline flips on the first squash call, and the result is `undefined`.
  - Control: the same inputs give MSE `1`, both with three arguments and with
    `() => false`.
- No existing test was edited.
- Red on base: with `DiscoverSquashAnalysis.ts` restored from `origin/Develop`
  and the tests run with `--no-check` (the base signature has no fourth
  parameter), the run gave `FAILED | 31 passed | 2 failed`. The failures were
  the two new tests: `overran by 15000 ms`, and `1` where `undefined` was
  expected.
- Head: every file in `test/ErrorGuidedStructuralEvolution/`, plus
  `test/discovery/DiscoverStructureSquash.ts`,
  `test/discovery/EGSETypedErrors.ts` and
  `test/wasm/WasmCompileFailureRecovery.ts`, gave
  `ok | 381 passed | 0 failed | 31 ignored`.
- On the head, `./quality.sh --lint-only` and `./quality.sh --check-only` both
  exit 0. `cspell -c docs/cspell.json` on the changed files is clean.

<!-- vibe-quality-gate-skipped reason="./quality.sh stops at its preflight: the native rust_scorer is not installed in this sandbox (environmental). The lint-only and check-only stages and the targeted suites above were run instead" -->

Not done or not checked:

- The test stage of the full `./quality.sh`.
- The GRQ-7 closing log and the root cause in the field (external, see above).
- The baseline `calculateSquashError` pass, one per neuron, still has no
  deadline check of its own. It is arithmetic only, and the race timer covers
  it.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
