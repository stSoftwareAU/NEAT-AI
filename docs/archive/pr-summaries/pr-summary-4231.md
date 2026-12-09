## Summary

#4233 (released as v7.1.62) made fine-tune cooperative, but it left Definition
of done item 3 partial: no test modelled a slow fine-tune or asserted a
heartbeat-gap bound or a time budget. This change is test-only. It adds two
deterministic slow-fine-tune tests to `test/NEAT/FineTuneCooperative.ts`. In
both, every candidate step of `FindTunePopulation.make` costs 250 ms on a fake
clock:

- The production heartbeat (`createHeartbeatBeat`) never reports a gap over 2 s,
  although the modelled fine-tune runs well past 2 s.
- With the run's end time set, fine-tune stops within one candidate step of it
  and keeps fewer candidates than an uncapped run.

Item 3 is still partial: there is no `evolveDir` run and no real slow
`fineTuneImprovement`. Item 4, fleet verification, can't be done yet. Part of
#4231.

## Spec

### Intent and Rationale

- AGENTS.md (Testing) bans `Date.now`, `performance.now` and busy-waits in
  `test/` files, so the issue's "busy-wait 200 ms per call" is modelled with a
  fake clock. The clock advances 250 ms at each candidate-step boundary. The
  test feeds it to the production pieces: the `fineTuneWork` admission, the
  `createCooperativeYield` 10 ms slicer (with its real `setTimeout` task turn)
  and the `createHeartbeatBeat` stall reporter.
- A real `evolveDir` run can't serve as a unit test. The hard deadline's grace
  is at least one minute (`computeHardDeadlineTS`), and `evolve` has no clock
  seam.

### Essential Design Decisions

- The new tests replace `work.yield` with a fake-clock wrapper around the
  production slicer. They show that `make` yields between candidate steps and
  honours `fineTuneWork`'s end-time admission. They do not cover the yield wired
  in `Neat.evolutionWork`, which the evolve-level tests from #4233 in the same
  file cover.
- `tuningScenario` gained an optional `seed`, and it now also returns `neat`.
  Existing callers pass nothing, so their `Neat` options are unchanged.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@f154d18c35cb — since
  2026-12-08T21:03:08Z (issue opened). The worker's check was unverified. The
  only commit since then that touches fine-tune is `f154d18c` (#4233, this
  issue's first PR, merged 2026-12-09T00:22Z). The repository has no INTENT.md.
  Classification: **partially superseded**. #4233 delivers items 1 and 2; this
  run works on the remainder.
- Fleet logs: I re-checked the fleet log repository's `Develop` branch at
  `3666549f` (2026-12-09T01:00Z) and found `GRQ-3-scorer.log`,
  `GRQ-7-nigel.log`, `GRQ-13-sloth.log` and `GRQ-25-rocket-degraded.log`. Every
  `[neat-ai] running version` line reads `7.1.60` (135 of 135), and there is no
  rocket@GRQ-3 log. v7.1.62 was published at 2026-12-09T00:22:31Z.

## Evidence

Backend/test-only change; no UI files are touched.

```mermaid
sequenceDiagram
    participant T as test (fake clock t)
    participant M as FindTunePopulation.make
    participant Y as createCooperativeYield (production)
    participant H as createHeartbeatBeat (production, setTimeout loop)
    loop each candidate step
        M->>T: work.yield(): t += 250 ms
        T->>Y: sliced() — real setTimeout task turn
        Y-->>H: heartbeat tick reads t, reports gap > 2 s as a stall
        M->>M: fineTuneWork.abandoned(): t >= endTimeTS? stop admitting
    end
```

## Reproduction

- **symptom** — fine-tune held the main thread, so the heartbeat gapped for
  minutes and the run overran its timeout.
- **status** — `partial` — reason: the fix landed in #4233, so both new tests
  pass on the base branch as well. To check they can fail, I temporarily removed
  the per-step `await continueEvolution(work)` from `runStepsCooperatively` in
  `src/NEAT/EvolutionWork.ts`. Both new tests went red, but through their
  positive-control assertions (the fake clock never advances), not the gap or
  end-time assertion. The field-scale slowness (a 68k-synapse creature on a
  contended host) is not reproduced.
- **regression test** —
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make with every candidate step costing 250 ms keeps the heartbeat gap within 2 s`
  and
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make stops within one candidate step of the run's end time`.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Fine-tune is bounded. Either make `FindTunePopulation.make`
  cooperative (yield on the same 10 ms slices #4230 uses for mutation, and check
  the abandonment epoch / `endTimeTS` between attempts), or cap its wall time
  per generation and stop adding fine-tuned creatures once the cap is hit —
  evidence: delivered by #4233 (`src/blackbox/FineTunePopulation.ts`
  `fineTuneWork` and the async `make`).
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make stops within one candidate step of the run's end time`
  adds a test — reviewer: met
- **met** — While fine-tune runs, the stall line and the independent watchdog
  report `fine-tune`, not the last heartbeat phase — evidence:
  `test/NEAT/FineTuneCooperative.ts::evolve: a heartbeat tick during fine-tune reports a stall in fine-tune`
  (from #4233) — reviewer: met
- **partial** — Regression test that would have caught this: add a test under
  `test/NEAT/` that injects a deliberately slow `fineTuneImprovement`, runs
  `evolveDir` with a short `timeoutMinutes`, and asserts (a) the heartbeat never
  gaps by more than a small bound, (b) the run finishes within
  `timeoutMinutes + grace`, and (c) any stall line names `fine-tune` — evidence:
  `test/NEAT/FineTuneCooperative.ts` — reviewer: partial — reason: (a) and (b)
  are now asserted on a fake clock at the `FindTunePopulation.make` level, and
  (c) by the evolve-level test from #4233. No test injects a slow
  `fineTuneImprovement` or runs `evolveDir` with a `timeoutMinutes`: AGENTS.md
  bans wall-clock waits in `test/`, the grace is at least a minute, and `evolve`
  has no clock seam.
- **missing** — Fleet verification: a quoted `[Timing]` line from a rocket@GRQ-3
  sampler Learn on the fixed release showing `fineTune` ≤ a few seconds of
  main-thread time per generation (or the cap firing), and a `[checkin-reserve]`
  line with no overrun — reviewer: missing — reason: v7.1.62 was published at
  00:22Z, and every log in the fleet log repository at `3666549f` still runs
  7.1.60. There is no rocket@GRQ-3 log from the fixed release yet.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Principle 3 (tests describe behaviour, not implementation):
  the control test "FindTunePopulation.make that never yields a task turn is
  reported as a stall in fine-tune" asserted `run.beats === 0`. Its stall line
  came from a manual beat with a constant phase — evidence:
  `test/NEAT/FineTuneCooperative.ts:465` — reason: fixed in this diff (the
  control test was removed in `267c5fea`)
- **clean** — Checked against AGENTS.md and docs/ENGINEERING_PRINCIPLES.md,
  because the repository has no CODING-STANDARDS.md. Neither marks a rule as
  enforced by review only. Areas checked: no timing APIs and no `Deno.env` in
  tests; `@std/assert` conventions; no source greps; the tick timer is cleared
  in `finally`; no `console.*` and no `@std/log`; Australian English; the
  existing `tuningScenario` callers are unchanged and still fail without their
  code. Optional notes left as they are: the `endTimeTS` cast copies the file's
  existing idiom, and the heartbeat tick races the slicer's `setTimeout(0)`
  (green on every run here).

## Test Plan

- Added to `test/NEAT/FineTuneCooperative.ts`:
  `FindTunePopulation.make with every candidate step costing 250 ms keeps the heartbeat gap within 2 s`
  and
  `FindTunePopulation.make stops within one candidate step of the run's end time`.
- Edited existing code in that file: only the shared `tuningScenario` helper
  (optional `seed`, also returns `neat`). No existing assertion changed. Its two
  existing callers pass no argument and build the same `Neat`.
- `./quality.sh < /dev/null` passed on `4ffdb8a4`: 10878 passed, 0 failed, 55
  ignored. The last commit, `267c5fea`, only removes the control test. After it,
  `deno fmt`, `deno lint` and `deno check` on the file were clean, and
  `deno test -A test/NEAT/FineTuneCooperative.ts test/blackbox/FineTunePopulationZeroScore.ts`
  passed (17 passed, 0 failed).

Not done or not checked: fleet verification (item 4); an `evolveDir`-level
slow-fine-tune run with wall-clock bounds (item 3). The full gate was not re-run
after the final test-only removal.
