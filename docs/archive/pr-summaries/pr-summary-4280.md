## Summary

With native analysis unavailable, discovery runs the squash and harmful-neuron
analyses in JavaScript. Before this change, the deadline was checked only before
and after a neuron's record load. Once the records were loaded, one neuron's
synchronous compute ran to the end, and the caller's race timer could not fire
while it ran. That is the issue's leading explanation for a worker that goes
silent with no native call open.

The compute now checks the deadline itself:

- `findCandidateSquash` checks every 1,024 records and before each candidate
  squash function.
- The harmful-neuron compute checks every 1,024 records.
- Once past the deadline, a compute discards its partial result. The per-neuron
  trace then logs
  `[discovery-analysis] … phase=exited outcome=skipped-deadline stage=compute`.

PR #4286 (merged) already bounded the fallback race by the analysis deadline,
forwarded that deadline to these analyses, and added the per-neuron entry and
exit trace. This PR builds on it, and adds a test that runs the fallback
analysis inside a real discovery Worker. The closing field log from GRQ-7 needs
a release, so this is Part of #4280.

## Spec

### Intent and Rationale

- A JavaScript timer cannot interrupt synchronous code on its own thread. The
  only way to bound a long synchronous compute is for the compute to check the
  deadline itself. `runTracedNeuronAnalysis` therefore hands its
  `isPastDeadline` check to `compute`.
- The check runs every 1,024 records rather than on every record. Each check
  costs a `Date.now()` call, and one check per 1,024 records keeps the overrun
  past the deadline small.

### Essential Design Decisions

- A compute stopped by the deadline returns `undefined` and drops its partial
  result. It never returns a squash candidate built from only some of the
  records. `harmfulSink` is written only by the over-threshold branch, which
  runs after the record loop has finished, so a stopped compute never writes a
  partial harmful candidate.
- When `compute` returns `undefined` and the deadline has passed, the trace logs
  `stage=compute`. A neuron that found no candidate and then crossed the
  deadline just before that check is labelled the same way. This affects only
  the log label, not whether the request answers.
- `findCandidateSquash` takes `isPastDeadline` as a trailing optional parameter
  that defaults to "never past". Existing callers behave as before, including
  the GPU path's private delegate, which this PR leaves alone.
- `calculateSquashErrorFromRaw` still makes one full pass over the records for
  each candidate squash, with no check inside it. The bound is therefore one
  candidate's pass, not 1,024 records.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@2118181bbe02 — since
  2026-12-15T03:06:16Z (issue opened). The worker's check was unverified, so I
  listed the commits with `gh api …/commits?sha=Develop&since=…&path=…` for
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts`,
  `…/DiscoverStructureAnalysis.ts` and `INTENT.md`. The only commit is
  `2118181bbe` (#4286, this issue's own first PR); none touched `INTENT.md`.
  Classification: **partially superseded**. #4286 delivered the trace and the
  deadline-bounded race, and this PR does the rest.
- The native `libneat_ai_backpropagation` is not installed in this sandbox, so
  the full `./quality.sh` stops at its preflight.

## Evidence

Backend-only change. The tests below drive the real squash and harmful-neuron
analyses. Synchronous compute time is modelled on a fake clock: the record
`value` getter, or the stubbed `IDENTITY.prototype.squash`, moves it forward.

```mermaid
flowchart LR
    E[phase=entered] --> Y[yield to event loop]
    Y -->|past| S1[skipped-deadline stage=before-load]
    Y --> L[load records]
    L -->|past| S2[skipped-deadline stage=after-load]
    L --> C["compute(records, isPastDeadline)<br/>check every 1,024 records<br/>and before each squash"]
    C -->|past| S3[skipped-deadline stage=compute]
    C --> O[outcome=candidate / none]
```

## Reproduction

- **symptom** — on a GPU-off host the discovery worker went quiet partway
  through analysis with no native call open, never answered its request, and was
  terminated at teardown with "their results are lost".
- **status** — `partial` — reason: the synchronous-compute overrun was
  reproduced red then green. Against the base code, the new request-level test
  ran the whole compute past the deadline and returned a `SELU` candidate where
  `[]` was expected. The `findCandidateSquash` and harmful-neuron tests also
  failed: each returned a candidate. All of them pass after the fix. The field
  silence itself was not reproduced, and whether the synchronous compute caused
  it on GRQ-7 is still unproven.
- **regression test** —
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts::squash analysis - a synchronous compute that outlasts the chunk deadline settles at the deadline, not after the whole compute (Issue #4280)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — Find what the worker is doing when it goes silent. At minimum,
  log entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts`
  (#4286, plus the `stage=compute` exit here),
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts::runTracedNeuronAnalysis - a compute stopped by the deadline logs a compute-stage skip`
  — reviewer: partial — reason: external: the "at minimum" logging is in place,
  and the Worker test shows both analyses' entry and exit lines in a real
  worker. Finding what the worker is doing still needs a GRQ-7 run
  (`NEAT_AI_DISCOVERY_GPU=off`, discovery logging on) on a release with this
  change, read for the last `[discovery-analysis] … phase=entered` line that has
  no matching `exited`.
- **partial** — A discovery past its analysis deadline always answers its
  request, with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoverSquashAnalysis.ts`
  (deadline checks inside `findCandidateSquash` and the harmful-neuron compute),
  `src/architecture/ErrorGuidedStructuralEvolution/DataRecorderAnalysis.ts` (the
  deadline-bounded race from #4286),
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts::squash analysis - a synchronous compute that outlasts the chunk deadline settles at the deadline, not after the whole compute (Issue #4280)`
  — reviewer: partial — reason: the deadline is now polled while records are
  prepared and before each candidate squash, but not inside one candidate's
  scoring pass. `calculateSquashErrorFromRaw` evaluates the whole record array
  synchronously with no poll or yield. If preparation finishes before the
  deadline and one candidate's pass outlasts the remaining budget plus grace,
  the race timer in `DataRecorderAnalysis.ts` cannot fire until that pass
  finishes, so teardown can still arrive before an answer. This is inferred from
  the source, not reproduced, and no test covers it: the Worker fixture's clock
  expires during the initial `IDENTITY` preparation pass. Bounding that pass
  needs a further change to `calculateSquashErrorFromRaw`.
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts::discovery Worker with native analysis unavailable answers by the analysis deadline plus grace when a focus neuron's squash/harmful compute outlasts it, and terminates cleanly (Issue #4280)`,
  with its control
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts::discovery Worker terminated with an unanswered request cannot be stopped cleanly (control for Issue #4280)`
  — reviewer: met
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  needs a NEAT-AI release with this change, run on nigel@GRQ-7
  (`NEAT_AI_DISCOVERY_GPU=off`), and that log quoted on the issue by whoever
  triages GRQ-7's logs.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — "Tests describe behaviour, not implementation"
  (`docs/ENGINEERING_PRINCIPLES.md` principle 3, `AGENTS.md` §Testing): earlier
  versions of the two synchronous-compute tests asserted how many times a record
  `value` getter was read, which pins how the analyser consumes its input rather
  than the result. — evidence:
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts` — reason:
  fixed in this diff. The tests assert only the observable result (no candidate
  when the deadline passes during the compute, plus the compute-stage skip line)
  against a no-deadline control that returns a `hidden-a` candidate.
- **clean** — reviewed against `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`
  (this repository has no `CODING-STANDARDS.md`). Review-enforced rules checked:
  no timing APIs in unit tests (a stubbed `Date.now` serves as the fake clock);
  performance kept in `bench/`; what-not-how tests; Australian English; test
  file naming; no `Deno.env` mutation. Also checked: the logging policy (no
  `console.*`), the `TopologyError` throw is kept, no TS fallback for a
  core-owned operation, and the neuron UUID and semantic version invariants are
  untouched. No existing test's expectation changed.

## Test Plan

- `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`:
  - New tests:
    - `findCandidateSquash - a deadline passing during the synchronous compute yields no candidate (Issue #4280)`.
      The control returns a `hidden-a` candidate.
    - `harmful-neuron analysis - a deadline passing during the synchronous compute yields no candidate and logs a compute-stage skip (Issue #4280)`.
      The control returns a 1-element candidate array.
    - `squash analysis - a synchronous compute that outlasts the chunk deadline settles at the deadline, not after the whole compute (Issue #4280)`.
      The control, with no deadline, returns the candidate after the whole
      compute.
    - `runTracedNeuronAnalysis - a compute stopped by the deadline logs a compute-stage skip`.
      The control logs `outcome=none`.
  - `prepareStructure` gained an optional `records` input. Its default is
    unchanged, and no existing test's assertions changed.
  - Red on the base code, checked by restoring the three source files from
    `2118181b`:
    - Without `--no-check`, the file does not type-check: there is no
      `isPastDeadline` parameter.
    - With `--no-check`, the squash, harmful-neuron and request-level tests each
      returned a candidate where none was expected, and the trace test failed
      with `TypeError: isPastDeadline is not a function`.
- `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` (new),
  with its worker
  `test/ErrorGuidedStructuralEvolution/fixtures/FallbackAnalysisDeadlineWorker.ts`:
  - `discovery Worker with native analysis unavailable answers by the analysis deadline plus grace when a focus neuron's squash/harmful compute outlasts it, and terminates cleanly (Issue #4280)`.
    A real Deno Worker, behind the production `setupWorkerMessageLoop`, runs the
    real `runAnalysisLoop` with every native analysis returning no result. One
    focus neuron has 20,000 records, and each `IDENTITY` squash call moves the
    worker's fake clock 1 ms, so its compute outlasts the 5,000 ms budget. The
    test asserts that the request is answered; that it settled at or after the
    deadline and no more than the 2,000 ms grace past it (more than one
    1,024-record check interval); that both analyses logged `phase=entered` and
    a `skipped-deadline` exit, one of them at `stage=compute`; and that after
    `terminate()` the handler's `couldNotBeStopped()` is false and no
    `results are lost` warning was logged.
  - `discovery Worker terminated with an unanswered request cannot be stopped cleanly (control for Issue #4280)`:
    the same worker, terminated with a request in flight, reports
    `couldNotBeStopped()` and logs `results are lost`. This shows the
    clean-termination assertion can fail.
  - Head: `ok | 2 passed | 0 failed`. Red on the base code (the three source
    files restored from `2118181b`, run with `--no-check`): the first test fails
    with
    `the request must settle by the deadline plus its 1000 ms grace,
    overran by 35100 ms of 20000 ms of work`.
    That red run used a 1,000 ms grace, since raised to 2,000 ms, which is still
    far below the overrun.
  - Known limits, from the spec reviewer: there is no timeout around the
    request, so a real hang would hang the test rather than fail it; and
    "settles by" is measured on the worker's fake clock when the analysis loop
    returns, not when the parent receives the answer.
- On the head: every file in `test/ErrorGuidedStructuralEvolution/`, plus
  `test/discovery/DiscoverStructureSquash.ts`,
  `test/discovery/EGSETypedErrors.ts` and
  `test/wasm/WasmCompileFailureRecovery.ts` (the other `findCandidateSquash`
  callers): `ok | 377 passed | 0 failed | 31 ignored`.
- `./quality.sh --lint-only` and `./quality.sh --check-only` on the head: both
  exit 0.

<!-- vibe-quality-gate-skipped reason="./quality.sh stops at its preflight: the native libneat_ai_backpropagation is not installed in this sandbox (environmental). The lint-only and check-only stages and the targeted suites above were run instead" -->

Not done or not checked:

- The full `./quality.sh` test stage.
- The full `test/ErrorGuidedStructuralEvolution/` suite was not re-run after the
  Worker test was added; only that new file was run.
- The Worker test drives `runAnalysisLoop` through a test worker, not the
  production `WorkerProcessor` `discover` path. That path starts with
  `recordDirectory`, which needs the native Discovery library, and that library
  is not installed in this sandbox.
- The GRQ-7 closing log and the field root cause (external, above).
- One candidate squash's `calculateSquashErrorFromRaw` pass is still
  uninterruptible. It is bounded by the record count, with no loop inside. This
  is why the "always answers" criterion is `partial`, not `met`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
