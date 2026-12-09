## Summary

This is the third PR for this issue. #4233 (v7.1.62) made fine-tune cooperative
and #4234 (v7.1.63) added fake-clock tests, but #4234's tests charged their cost
per `work.yield` call. A synchronous stretch between two yields would not have
failed them, so Definition of done item 3(a), the heartbeat-gap bound, was not
asserted.

This change is test-only. It adds one test to `test/NEAT/FineTuneCooperative.ts`
that charges the fake clock for the fine-tune work itself: 1.5 fake ms per
random draw the tuning makes. A real `setTimeout` loop stands in for the
main-loop heartbeat and records the largest fake-time gap between its ticks. The
same fixture is run twice:

- **Thread held:** `work.yield` resolves on a microtask only, the way the
  pre-#4233 fine-tune behaved. The heartbeat gaps 14,385 ms, over the 2 s bound.
- **Cooperative:** the production `createCooperativeYield` slicer runs on the
  fake clock. The largest gap is 849 ms, about one candidate step, and fine-tune
  makes the same 17 candidates as the thread-held run.

Item 3 is still partial, because no test runs `evolveDir` with a short
`timeoutMinutes`. Item 4, fleet verification, can't be done until a fixed
release runs on rocket@GRQ-3. Part of #4231.

## Spec

### Intent and Rationale

- AGENTS.md (Testing) bans `Date.now`, `performance.now` and busy-waits in
  `test/` files, so the issue's "busy-wait 200 ms per call" is modelled on a
  fake clock. Charging the cost to random draws puts it inside the candidate
  work, which a per-yield charge cannot do.
- The positive control is behavioural: the same fixture with only the yield
  changed must breach the bound. An earlier draft asserted a minimum modelled
  total instead. The Standards reviewer flagged that as an assertion on the
  internal draw count, so it was replaced.

### Essential Design Decisions

- Random draws are the work counter because fine-tune's per-candidate cost
  (`tuneRandomize` → `quantumAdjust`) draws once per adjusted weight or bias.
  Steps that draw nothing, such as `compactVariants` and `candidate.fix()`, are
  charged zero. If tuning stops drawing in TypeScript (for example, it moves to
  NEAT-AI-core), the thread-held control fails loudly rather than letting the
  bound pass vacuously.
- `drawChargedScenario` pairs a 60-hidden, 500-synapse creature with a partner
  that differs in every weight and bias. The small `tuningScenario` creature
  draws only 9 times per `make`, which is too few to tell the two runs apart.
- No `evolveDir` run was added. The hard-deadline grace is at least a minute
  (`computeHardDeadlineTS`), and `Neat.evolutionWork` builds its slicer on
  `performance.now()` with no clock seam. A run-level test would need that seam
  in production code or a real wait.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@e3bfc40b2559 — since
  2026-12-08T21:03:08Z (issue opened). The worker's check was unverified, so I
  listed the commits myself through the commits API for
  `src/blackbox/FineTunePopulation.ts` and `src/NEAT/NeatEvolution.ts`. The only
  hit is `f154d18c` (#4233, this issue's first PR). `e3bfc40b` (#4234, this
  issue's second PR) touched only the test file. The repository has no
  INTENT.md. Classification: **partially superseded**. #4233 delivered items 1
  and 2, and this run works on item 3.
- Fleet logs: the fleet log repository's `Develop` branch at `b5b87191`
  (2026-12-09T02:13Z) holds `GRQ-13-sloth.log`, `GRQ-25-rocket-degraded.log`,
  `GRQ-3-scorer.log`, `GRQ-7-nigel.log` and `Mac-Ultra-M2-elephant.log`. Every
  `[neat-ai] running version` line reads 7.1.60, and none is from rocket@GRQ-3.

## Evidence

Test-only change; no UI files are touched.

```mermaid
sequenceDiagram
    participant H as setTimeout heartbeat (records max fake-time gap)
    participant M as FindTunePopulation.make
    participant R as global RNG (wrapped: +1.5 fake ms per draw)
    participant Y as work.yield
    loop each candidate step
        M->>R: tuning draws (fake clock advances)
        M->>Y: yield
        alt cooperative (production slicer, fake clock)
            Y-->>H: task turn: tick records gap ≤ one step
        else thread held (microtask only)
            Y-->>M: no task turn: gap keeps growing
        end
    end
```

## Reproduction

- **symptom** — fine-tune held the main thread, so the heartbeat gapped for
  minutes ("main loop stalled for 249758ms … fineTune=245319ms").
- **status** — `partial` — reason: #4233 already fixed it on the base branch, so
  the new test passes there too. To show it can fail, I temporarily replaced the
  per-step `await continueEvolution(work)` in `runStepsCooperatively`
  (`src/NEAT/EvolutionWork.ts`) with an abandonment check that never yields. The
  new test then failed with
  `AssertionError: the heartbeat gapped 14385ms, over the 2000ms bound`, and the
  file was restored afterwards. The field-scale slowness (a 68k-synapse creature
  on a contended host) is not reproduced.
- **regression test** —
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make never holds the thread for more than the heartbeat bound while each candidate step's work is slow`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — Fine-tune is bounded. Either make `FindTunePopulation.make`
  cooperative (yield on the same 10 ms slices #4230 uses for mutation, and check
  the abandonment epoch / `endTimeTS` between attempts), or cap its wall time
  per generation and stop adding fine-tuned creatures once the cap is hit —
  evidence: delivered by #4233 (`src/blackbox/FineTunePopulation.ts`
  `fineTuneWork` and the async `make`);
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make stops admitting candidates once its work is abandoned`
  and
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make never holds the thread for more than the heartbeat bound while each candidate step's work is slow`
  — reviewer: met
- **met** — While fine-tune runs, the stall line and the independent watchdog
  report `fine-tune`, not the last heartbeat phase — evidence:
  `test/NEAT/FineTuneCooperative.ts::evolve: a heartbeat tick during fine-tune reports a stall in fine-tune`
  (from #4233) and
  `test/NEAT/EventLoopWatchdog_test.ts::EventLoopWatchdogPhase: every listed phase is named as itself in the breach line`
  — reviewer: met
- **partial** — Regression test that would have caught this: add a test under
  `test/NEAT/` that injects a deliberately slow `fineTuneImprovement`, runs
  `evolveDir` with a short `timeoutMinutes`, and asserts that (a) the main-loop
  heartbeat never gaps by more than a small bound, (b) the run finishes within
  `timeoutMinutes + grace`, and (c) any stall line names `fine-tune` — evidence:
  `test/NEAT/FineTuneCooperative.ts` — reviewer: partial — reason: (a) is now
  asserted at the `make` level with the cost charged to the candidate work (this
  diff). (c) is covered by the evolve-level stall test from #4233. (b) is
  covered only by the end-time admission tests ("stops within one candidate step
  of the run's end time"; "a generation past the run's end time admits no
  fine-tune pairing and still completes"). No test runs `evolveDir` with a short
  `timeoutMinutes`, because the grace is at least a minute and `evolve` has no
  clock seam.
- **missing** — Fleet verification: a quoted `[Timing]` line from a rocket@GRQ-3
  sampler Learn on the fixed release showing `fineTune` ≤ a few seconds of
  main-thread time per generation (or the cap firing), and a `[checkin-reserve]`
  line with no overrun — reviewer: missing — reason: every log in the fleet log
  repository at `b5b87191` still runs 7.1.60, and none is from rocket@GRQ-3 on
  v7.1.62 or later.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Tests describe behaviour, not implementation
  (`docs/ENGINEERING_PRINCIPLES.md` principle 3): the positive control
  `run.clock >= 5 * HEARTBEAT_GAP_BOUND_MS` asserted how many random draws
  `make` makes — evidence: `test/NEAT/FineTuneCooperative.ts:583` — reason:
  fixed in this diff. It was replaced by the thread-held run, which must breach
  the bound, plus an equal-candidates assertion.
- **clean** — The repository has no CODING-STANDARDS.md, so the reviewer used
  AGENTS.md and `docs/ENGINEERING_PRINCIPLES.md`. Neither marks a rule as
  enforced by review only. Areas checked: no `Date.now`, `performance.now` or
  `Deno.env`; the RNG is restored and the timer cleared in `finally`; no
  `console.*` or `@std/log`; `@std/assert` conventions; Australian English; no
  existing expectation changed. Optional notes left as they are: the real
  zero-delay `setTimeout` heartbeat follows the pattern already in this file,
  and the 849 ms gap leaves a 2.3× margin under the bound.

## Test Plan

- Added to `test/NEAT/FineTuneCooperative.ts`:
  `FindTunePopulation.make never holds the thread for more than the heartbeat bound while each candidate step's work is slow`,
  with helpers `drawChargedScenario` and `runDrawChargedFineTune`. The file's
  header comment now describes it. No existing test or assertion was edited.
- Red check: with the per-step yield removed from `runStepsCooperatively`, the
  new test failed on the bound (14,385 ms against 2,000 ms). The source was
  restored.
- `deno fmt --check`, `deno lint` and `deno check` on the file were clean, and
  `deno test -A test/NEAT/FineTuneCooperative.ts` gave 12 passed, 0 failed.
- `./quality.sh --rust-scorer-bin=<rust_scorer built from ../NEAT-AI-scorer c6af5d9>`:
  exit 0, `ok | 10878 passed (5 steps) | 0 failed | 55 ignored (15m18s)`. The
  new test is among the passes.

Not done or not checked: an `evolveDir`-level slow-fine-tune run with a
wall-clock bound (item 3(b) as written), and fleet verification (item 4).
