## Summary

Discovery's error-share estimator, `CreatureErrorImpactEstimator`, walked every
distinct path from each output back to the inputs with no memoisation, so its
cost grew as fan-in^depth. `findCandidateSquash` builds it through
`calculateNeuronImpact` only when it finds a better squash, and once started the
walk runs synchronously, so the analysis race timer cannot fire while it runs.
`#computeShares` now makes one pass over neuron indices from highest to lowest,
linear in synapses. On acyclic creatures it gives the same shares.

`findCandidateSquash` also checks the deadline just before and just after the
impact estimate. If the deadline has passed, it returns an explicit
`skipped-deadline` instead of a candidate scored late. A new worker test runs
the deep creature through the fallback worker with a deadline. The squash
analysis returns a candidate there, and the request answers by its deadline. The
GRQ closing log still needs a release. Part of #4280.

## Spec

### Intent and Rationale

- The trusted owner comment of 2026-12-16 traced the remaining silence to
  `propagateShare` in `src/discovery/NeuronErrorImpactEstimator.ts`. Its
  measurements put construction at 10 s for a 10-layer creature, rising about 6×
  per extra layer. The production creature had 2,885 neurons and 17,376
  synapses.
- A deadline check inside the walk would only end the stall early, and the
  candidate would still be lost. Making the walk linear removes the stall.

### Essential Design Decisions

- A forward synapse always runs from a lower index to a higher one (`from < to`,
  `src/architecture/ForwardOnlySynapseGuard.ts`). Walking indices downwards
  therefore completes each neuron's share before it is split upstream, which
  equals the old sum over paths.
- The rule for recurrent synapses (`from >= to`): the share a recurrent synapse
  carries is credited to its source once and is not propagated further. For a
  self-loop and a simple backward edge whose source is already at the cap, this
  gives the old numbers. When the source of a backward edge was not on the
  current path, the old walk carried on past it; that shape now stops at the
  source. A test pins that shape (see the Test Plan). Forward-only creatures,
  the production default, are unaffected.
- Shares are still capped at 1, and `getNeuronShare` / `getSynapseShare` are
  unchanged.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@2ee42e805c94 — since
  2026-12-15T03:06:16Z (issue opened). The worker could not verify it, and in
  this run `gh` was rate-limited (`GraphQL: API rate limit already exceeded`),
  so I could not list the commits again myself. The previous run's summary (this
  file on Develop) found only this issue's own PRs #4286 and #4289 on the named
  files, and no `INTENT.md` commits. Classification: **partially superseded**.
  #4286, #4289 and #4291 delivered the trace, the deadline checks and the worker
  regression test. This PR fixes the root cause the owner identified afterwards
  on 9.1.24.
- Not proven: that this walk is what hung on GRQ-7 and GRQ-16. It fits every
  log. The owner's measurement and the two tests below show it never finishes on
  a deep creature.

## Evidence

This is a backend-only change. Evidence comes from the tests below and from red
runs against the old estimator.

```mermaid
flowchart LR
    F[findCandidateSquash finds a better squash] --> I[calculateNeuronImpact]
    I --> E[new CreatureErrorImpactEstimator]
    E -->|before: every path, fan-in^depth| H[thread held; race timer cannot fire]
    E -->|after: one reverse pass over indices, O synapses| R[candidate returned]
```

## Reproduction

- **symptom** — on a GPU-off host, a discovery went quiet after a squash
  analysis entered and never exited. Its request was never answered, and the
  `evolveDir` teardown logged
  `terminated with 1 task(s) still in flight (2) — their results are lost (GRQ #4489)`.
- **status** — `partial` — reason: the hang in the estimator was reproduced red
  then green. With `src/discovery/NeuronErrorImpactEstimator.ts` restored from
  the base, both deep-creature tests were killed by `timeout` (exit 124): the
  estimator test at 60 s and the `findCandidateSquash` test at 90 s. Both pass
  on the head, in milliseconds. The field silence itself, a GRQ worker on the
  production creature, was not reproduced.
- **regression test** —
  `test/discovery/NeuronErrorImpactEstimator.ts::NeuronErrorImpactEstimator finishes on a deep layered creature whose path count grows exponentially (Issue #4280)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Find what the worker is doing when it goes silent. At minimum, log
  entry and exit for each neuron's squash and harmful-neuron analysis, as
  `[discovery-native]` already does for FFI calls. — evidence:
  `src/architecture/ErrorGuidedStructuralEvolution/NeuronAnalysisTrace.ts` (from
  #4286/#4289); that trace located the squash analysis this diff fixes —
  reviewer: met
- **met** — A discovery past its analysis deadline always answers its request,
  with partial results or an explicit timeout, in the
  native-analysis-unavailable path too. — evidence:
  `src/discovery/NeuronErrorImpactEstimator.ts`,
  `src/architecture/ErrorGuidedStructuralEvolution/DiscoverSquashAnalysis.ts`
  (deadline checks on both sides of `calculateNeuronImpactFn`),
  `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts::findCandidateSquash - a deadline passing during the neuron-impact estimate on a deep layered creature yields no candidate (Issue #4280)`,
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts::discovery Worker with native analysis unavailable finds a better squash on a deep layered creature, answers by the analysis deadline, and terminates cleanly (Issue #4280)`
  — reviewer: met
- **met** — Regression test: run the analysis with native analysis unavailable
  and one focus neuron whose squash / harmful analysis outlasts the deadline.
  Assert that the request settles by the deadline plus its grace period, and
  that the worker terminates cleanly. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts` (from
  #4289) — reviewer: met
- **missing** — Closing evidence: a quoted GRQ-7 log on the fixed release where
  a discovery completes and its `evolveDir` teardown has no `results are lost`
  and no `could not be stopped` line. — reviewer: missing — reason: external:
  needs a NEAT-AI release with this change, pinned by GRQ and run on GRQ-7 or
  GRQ-16 (no GPU). The log triage then quotes a discovery whose squash analysis
  exits `outcome=candidate` and whose teardown has neither line.
- **met** — Compute the shares in one reverse-topological pass (linear in
  synapses), with a defined rule for recurrent cycles. — evidence:
  `src/discovery/NeuronErrorImpactEstimator.ts` (`#computeShares`),
  `test/discovery/NeuronErrorImpactEstimator.ts::NeuronErrorImpactEstimator credits a self-loop source once`,
  `test/discovery/NeuronErrorImpactEstimator.ts::NeuronErrorImpactEstimator credits the source of a backward edge once`,
  `test/discovery/NeuronErrorImpactEstimator.ts::NeuronErrorImpactEstimator stops at the source of a backward edge that was off the path (Issue #4280)`
  — reviewer: met
- **met** — Regression test: build `CreatureErrorImpactEstimator` on a deep
  layered creature (for example 20 layers, fan-in 6). Today it would effectively
  never finish. Also assert that shares on small acyclic creatures match the
  current implementation. — evidence:
  `test/discovery/NeuronErrorImpactEstimator.ts::NeuronErrorImpactEstimator finishes on a deep layered creature whose path count grows exponentially (Issue #4280)`,
  `test/discovery/NeuronErrorImpactEstimator.ts::NeuronErrorImpactEstimator matches the sum over every path on an acyclic creature with shared upstream paths`
  (which also passes on the old code) — reviewer: met
- **met** — Regression test: a fallback-path discovery on that creature **where
  a better squash exists**, so the candidate branch runs, answers by its
  deadline. — evidence:
  `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts::discovery Worker with native analysis unavailable finds a better squash on a deep layered creature, answers by the analysis deadline, and terminates cleanly (Issue #4280)`
  (deep creature through the fallback worker fixture, native analysis refused,
  asserts `outcome=candidate`, settles by the deadline, terminates cleanly; on
  the base estimator it is killed by `timeout 60`, exit 124) — reviewer: met
- **unrequested** — `makeDeepLayeredCreature` in
  `test/fixtures/DeepLayeredCreature.ts` takes `width`, `layers`, `fanIn` and
  `squash` options that no caller passes — reviewer: unrequested — reason: a
  test fixture shared by the two deep-creature tests; its defaults are the
  creature the owner asked for

## Standards Review

<!-- vibe-standards-review inputs="diff+AGENTS.md+docs/ENGINEERING_PRINCIPLES.md" -->

- **clean** — no violations. The repository has no `CODING-STANDARDS.md`, so the
  reviewer used `AGENTS.md` and `docs/ENGINEERING_PRINCIPLES.md`; neither marks
  any rule as enforced by review only. Areas checked and found compliant:
  - the algorithm's parity on acyclic creatures, with the hand-worked literals
    checked
  - the neuron UUID, creature `uuid` and `semanticVersion` invariants
  - synapse identity
  - no timing APIs, no `Deno.env` mutation and no source-grepping in tests
  - no `console.*` and no new dependency
  - no TypeScript fallback or dual path: the recursion is deleted
  - Australian English and NEAT vs NEAT-AI terminology
  - `CHANGELOG.md`, `docs/DISCOVERY_DIR.md` and the class doc comment, which
    match the code

  Optional notes, not chased:
  - The `impactCalls >= 1` positive control is close to the "method was called"
    pattern.
  - The test comments say `h1`/`h2` for `hidden-a`/`hidden-b`.

## Test Plan

- `test/discovery/NeuronErrorImpactEstimator.ts`, five new tests; the existing
  three are unchanged:
  - **shared upstream paths** — hand-computed literals 1, 3/4, 7/16, 7/24 and
    17/24. Passes on the old and the new code (parity).
  - **deep layered creature** (30 inputs, 20 × 30 hidden, fan-in 6) — every
    non-output share is 1/30. A positive control asserts 631 neurons and 3,630
    synapses. On the old code: killed by `timeout 60` (exit 124).
  - **self-loop** and **backward edge** — literal shares for the recurrent rule.
    Each asserts that its recurrent synapse survived loading. Both pass on the
    old code too. Their recurrent source already holds a raw share of 1, so the
    cap hides the credit; they pin only that the credit is not propagated
    further.
  - **backward edge off the path** — input-0→hidden-a, hidden-b→hidden-a
    (backward), input-0→hidden-b, hidden-a→output-0, all weight 1. The source
    stays below the cap, so the rule is visible: hidden-b = 1/2 (0 if a
    recurrent synapse credited nothing) and input-0 = 1/2 (1 on the old walk,
    which carried on past hidden-b). With the base estimator restored the test
    fails with `Expected actual: "1" to be close to "5e-1"`; it passes on the
    head.
- `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`, new test
  `findCandidateSquash - finds a better squash on a deep layered creature and returns, with the real neuron-impact estimate (Issue #4280)`.
  It focuses `L10-n0`, uses records that yield a candidate and wires the real
  `calculateNeuronImpact`. On the old code: killed by `timeout 90` (exit 124).
- `test/ErrorGuidedStructuralEvolution/NeuronAnalysisDeadline.ts`, new test
  `findCandidateSquash - a deadline passing during the neuron-impact estimate on a deep layered creature yields no candidate (Issue #4280)`.
- `test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts`, new
  test for the deep creature through the worker. The fixture
  `fixtures/FallbackAnalysisDeadlineWorker.ts` now runs the creature the request
  carries when it has neurons, with a fake clock that moves 1 ms per read. The
  test passes on the head in about 1 s. With the base estimator it was killed by
  `timeout 60` (exit 124). The fake clock does not count the estimator's own
  time, so a regression shows up as a hang rather than an assertion failure.
- On the head after these additions, both files passed:
  `ok | 16 passed | 0 failed` and `ok | 3 passed | 0 failed`.
- `test/fixtures/DeepLayeredCreature.ts` (new) is the shared fixture.
- On the head, these test runs passed:
  - both test files above together: `ok | 24 passed | 0 failed`
  - the 13 `test/ErrorGuidedStructuralEvolution/` files that use the neuron
    impact, plus `test/discovery/DiscoverStructureSquash.ts`:
    `ok | 87 passed | 0 failed | 1 ignored`
- `./quality.sh --skip-discovery` on the head:
  `FAILED | 9883 passed (2 steps) | 2 failed | 45 ignored (21m27s)`.
  - The two failures were `test/NEAT/EventLoopWatchdog_test.ts`
    (`breach line missing from stderr`) and
    `test/NEAT/TrainingLoopAllocations.ts`
    (`Error should remain bounded after training`).
  - Neither test reaches the estimator. Re-run alone on the same head, both
    files gave `ok | 43 passed | 0 failed`.
- Plain `./quality.sh` stops at its preflight with
  `❌ Discovery library file not found`, because the discovery library is not
  installed in this sandbox.

<!-- vibe-quality-gate-skipped reason="./quality.sh stops at the discovery-library preflight in this sandbox (environmental); ./quality.sh --skip-discovery ran instead: 9883 passed, 2 failed in unrelated files that pass when re-run alone" -->

Not done or not checked:

- The GRQ closing log (external, see above).
- `./quality.sh` was not re-run after the deadline checks and the worker test
  were added. The worker re-runs it.
- A synchronous estimate still cannot be stopped part-way. Its cost past the
  deadline is bounded by the estimator now being linear-time.
- The intent revalidation `gh api` listing, which failed because of the rate
  limit.
- `cspell`: not installed in this sandbox.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
