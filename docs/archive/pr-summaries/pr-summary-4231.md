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

A second new test, `test/NEAT/FineTuneEvolveDirHeartbeat.ts`, runs `evolveDir`
itself with `timeoutMinutes: 1`, the shortest value the config accepts. Every
random draw made from fine-tune blocks the main thread for 1.5 s. The test
checks the production heartbeat's stall lines and a `timeoutMinutes + grace`
timer. It reads no clock itself. Item 4, fleet verification, can't be done until
a fixed release runs on rocket@GRQ-3. Part of #4231.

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
- The `evolveDir` test uses a real one-minute run and no production change. The
  heartbeat is the production `armEventLoopWatchdog`, passed in through
  `deps.armWatchdog` with a 100 ms interval and a 1.3 s stall threshold, so each
  slow draw is reported. The slow draw is `Atomics.wait` on a cell nobody
  notifies, which reads no clock and burns no CPU. Draws are slowed when
  `FineTunePopulation.ts` is on the call stack (the trace limit is raised to 100
  frames), not by the reported phase, so check (c) does not check the same
  signal that drives it. Fine-tune gets a fixed 40% share of a 300-creature
  population, so one uncapped generation of it outlasts the hard cap.
- Bound for (a): 5 s, which allows three slow draws between task turns. `make`
  picks a partner with two draws in one step. A 3 s bound failed on the fixed
  branch with a 3,024 ms gap, as the Spec reviewer reported.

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
- **met** — Regression test that would have caught this: add a test under
  `test/NEAT/` that injects a deliberately slow `fineTuneImprovement`, runs
  `evolveDir` with a short `timeoutMinutes`, and asserts that (a) the main-loop
  heartbeat never gaps by more than a small bound, (b) the run finishes within
  `timeoutMinutes + grace`, and (c) any stall line names `fine-tune` — evidence:
  `test/NEAT/FineTuneEvolveDirHeartbeat.ts::evolveDir: a slow fine-tune keeps the heartbeat within its bound, ends within timeoutMinutes + grace, and stalls name fine-tune`
  — reviewer: met — the first Spec review was partial, because the 3 s bound
  failed with a 3,024 ms gap and slow-draw detection depended on V8's default
  stack depth. Both were fixed, and the re-review found (a), (b) and (c)
  asserted. The red run fails on (b).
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
- **violation** — Resource cleanup in the new `evolveDir` test: the bound timer
  and temp directories were created before the `try`, so a throw from setup
  would leak them — evidence: `test/NEAT/FineTuneEvolveDirHeartbeat.ts` —
  reason: fixed in this diff. They are now created inside the `try` and cleaned
  up in `finally`.
- **violation** — The Standards reviewer raised three points about the
  `evolveDir` test that are disputed rather than fixed. (1) Its assertions are
  elapsed-time bounds measured by the production heartbeat and a real
  `setTimeout`. The criterion asks for exactly those bounds, and the test reads
  no clock itself. (2) A stall of 1.4 s or more outside fine-tune would fail
  check (c). The threshold was raised from 0.9 s to 1.4 s to make that less
  likely. (3) Matching the source file name `FineTunePopulation.ts` couples the
  test to that file, and `slowDraws > 0` makes any break loud — evidence:
  `test/NEAT/FineTuneEvolveDirHeartbeat.ts` — reason: disputed; left for the
  reviewer.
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

- Added `test/NEAT/FineTuneEvolveDirHeartbeat.ts` (one test, about 61 s, no CPU
  burn). `deno fmt`, `deno lint` and `deno check` on it were clean.
- Red check for it: in a scratch worktree, `fineTuneWork` was changed to never
  yield and never abandon, which is the pre-#4233 fine-tune. The test then
  failed with
  `AssertionError: … evolveDir did not finish within 120000ms (timeoutMinutes + grace)`
  after 3m2s. An earlier 150-creature version of the same red run failed on the
  end-time check instead, at 95 s.
- Green check on the fixed branch with the 3 s bound failed once, with a 3,024
  ms gap. That is why the bound is now 5 s.

Not done or not checked: fleet verification (item 4), and a run of
`./quality.sh` after the new test was added (the worker re-runs it).
