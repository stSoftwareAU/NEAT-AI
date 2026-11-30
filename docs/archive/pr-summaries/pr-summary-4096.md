## Summary

The generation-11 block in this issue ended inside the fitness window. The
latest field log (2026-11-29, neat-ai 7.1.41, a 24 GB host with no swap-backed
heap grant) shows where blocks of that shape go. In every one of its 22
generations, 4.2–13.3 s of main-thread time is covered by no `[Timing]` phase.
Each stall that starts while the phase reads `fitness` is about that unitemised
time plus `mutation=` plus part of `deduplication=`. The batch scorer's await on
its subprocess leaves timers running, so these are synchronous main-thread work,
not paging.

A CPU profile of `evolveDir` on a production-shape creature finds one large
candidate: the fine-tune population (`FindTunePopulation.make` →
`fineTuneImprovement`). It took 8.6 s of the 10.9 s main-thread time inside
`evolve`, was reported as `untracked`, and was not itemised. This PR names it: a
new watchdog phase `fine-tune`, a `fineTune=` field in `[Timing]`, and a bench
that reproduces the cost. No evolution behaviour changes.

The PR also places the 7.0.62 generation-11 stall by log analysis. Its
in-process hard-cap lines printed after the watchdog breach line, which a busy
main thread cannot do and a free one does minutes earlier. So main-thread work
inside fitness is excluded as the cause, and the reading left is a suspension of
the whole process (host sleep, App Nap or a host-wide stall). The log cannot say
which, so the cause is not identified. A child-process test models the two
timers and shows that only a whole-process suspension makes the poll first see
the hard cap well past the watchdog margin. Part of #4096.

## Spec

### Intent and Rationale

- The heartbeat, its breach fields and the subprocess regression tests are
  already on the base branch (#4101, #4136, #4140, #4152, #4195). The open
  criterion is the root cause, so this run measured where main-thread time goes
  instead of guessing.
- The generation-11 log order is explained from the code and tested on a model
  of the two timers, not on a full `evolveDir`. The test shows what a suspension
  does to a poll like `awaitWithinHardDeadline`'s. It does not identify what
  suspended the 7.0.62 process.
- A phase marker plus a `[Timing]` field turns "inferred from unitemised time"
  into a measured fact in the next field log, at almost no cost. Changing
  fine-tune behaviour on an inferred field attribution would be a speculative
  fix, which the repo's testing rules rule out.

### Essential Design Decisions

- `fine-tune` is appended to the end of `EVENT_LOOP_WATCHDOG_PHASES`, so the
  shared-memory index of every existing phase is unchanged.
- The marker follows the existing `mutation` pattern: set before
  `ftp.make(...)`, cleared to `untracked` after it, with no `try/finally`. A
  throw aborts the generation anyway.
- `fineTune=` is always printed, between `writeScores=` and `mutation=`, in
  generation order. `phaseTiming`, throughput and utilisation are unchanged (out
  of scope).

### Undiscoverable Facts

- Source log: `GRQ-25-rocket.log` in the downstream production log archive,
  commit `427ea8a` (2026-11-29). Its heap grant is 6,988 MB against 9,830 MB
  available, and it has no `heap-clamp` or swap line.
- In the 7.1.41 `[Timing]` line, `resultProcessing`, `speciation` and `preWarm`
  overlap `breeding`, `writeScores` and `deduplication`. The pipeline-overlap
  comment in `src/NEAT/NeatEvolution.ts` says so, which is why the unitemised
  sum leaves them out.
- The NEAT-AI-core fix branch for the `SUB_CONN` quadratic
  (`fix/splice-identity-quadratic-neat-ai-4096`, from #4195) still has no PR.
  The worker refused to open it: "stSoftwareAU/NEAT-AI-core is not a dependency
  stSoftwareAU/NEAT-AI declares". That is the undeclared-repo case, so this run
  pushed nothing to it. The owning repository is stSoftwareAU/NEAT-AI-core.
- The quality gate needs a native `rust_scorer`, and this host had none. It was
  built from NEAT-AI-scorer (v1.1.110, core tag v0.23.7) in a scratch directory
  and passed via `--rust-scorer-bin`.

## Evidence

Backend-only change; no UI file is touched. The timings below are indicative
only, taken on a shared aarch64 Linux host with Deno 2.9.8, and not a gate.

- Field stalls whose last phase was `fitness` (from `docs/TIMEOUTS.md`, "Field
  observation (2026-11-29)"). Example: stall 15,080 ms, fitness 5,441, mutation
  4,282, deduplication 4,403, unitemised 10,207.
- CPU profile (`deno run --cpu-prof`) of `evolveDir`:
  - Setup: 5,300 neurons / 87,876 synapses, popSize 6, 7 generations.
  - Inside `evolve`, 10,893 ms of main-thread time. `FindTunePopulation.make`
    took 8,570 ms of it, and `fineTuneImprovement` 7,997 ms.
- `bench/FineTuneImprovementProductionScale.ts`, one `fineTuneImprovement` call
  per case:

  | Neurons |  popSize 1 | popSize 4 |
  | ------: | ---------: | --------: |
  |   5,300 | 462–537 ms | 1.4–1.7 s |
  |  10,588 |  1.0–1.3 s | 3.7–5.5 s |

- The batch scorer's subprocess await does not block timers. On this host, the
  largest timer gap was 108 ms during a 2 s child process.

```mermaid
flowchart LR
    F["fitness<br/>(await rust_scorer — timers run)"] --> U["untracked bookkeeping"]
    U --> W["write-scores"] --> FT["fine-tune (new)<br/>FindTunePopulation.make<br/>synchronous"]
    FT --> P["parent-selection"] --> B["breeding"] --> M["mutation"] --> D["deduplication"]
```

Issue numbers cited, each looked up in this run: #4096 (this issue); #4101,
#4136, #4140, #4152 and #4195 (earlier PRs for it).

## Reproduction

- **symptom** — the main loop stopped servicing timers past the hard cap, and
  the breach line could not say which work blocked it. Field stalls still read
  `untracked` or span `fitness` → `deduplication`.
- **status** — `partial` — reason: the multi-second synchronous cost of the
  fine-tune population is reproduced at production scale (bench and CPU
  profile). Attributing the field's unitemised time to it is inferred. The
  7.0.62 generation-11 block is placed as a whole-process suspension by log
  analysis and a model fixture, not reproduced in a full `evolveDir`, and what
  suspended the process is not identified.
- **suspension analysis** — `test/creature/EvolveRunWatchdogSuspension_test.ts`
  runs a child `deno run` that arms the real run watchdog past generation 2 and
  runs the real `shouldAbandonInFlight` poll against the watchdog's hard cap. A
  synchronous main-thread loop is killed with the breach line and the poll never
  prints. A `SIGSTOP`/`SIGCONT` whole-process suspension makes the poll print
  its first sighting of the cap with `late=<n>ms`, and the test asserts `n` is
  at least 2,000 ms, above the 1 s poll interval and the 1 s margin. With the
  suspension string emptied, the poll was 633 ms late and the case failed. The
  test does not assert the order of the poll and breach lines, which is a race
  on resume (12 local runs: poll line in 11, after the breach line in 2 of
  them).
- **regression test** —
  `test/NEAT/EvolveBreedingPhaseMarks_test.ts::evolve: the fine-tune population is announced as fine-tune, after write-scores and before parent-selection (Issue #4096)`
  and
  `test/NEAT/EvolveBreedingPhaseMarks_test.ts::evolve: the verbose [Timing] line itemises fineTune= between writeScores= and mutation= (Issue #4096)`.
  Both were observed failing with the base `src/NEAT/NeatEvolution.ts` and
  passing after the change.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The watchdog gets a main-thread heartbeat: a `SharedArrayBuffer`
  timestamp the main loop bumps on a timer, read by `EventLoopWatchdogWorker`. —
  evidence: `src/NEAT/EventLoopWatchdog.ts`,
  `src/NEAT/EventLoopWatchdogWorker.ts` (earlier PRs). This diff adds the
  `fine-tune` phase that `inFlightPhase` can now name. — reviewer: met
- **partial** — Root cause of the generation-11 stall identified, or reproduced
  or excluded with quoted evidence. — evidence: `docs/TIMEOUTS.md` ("Field
  observation (2026-11-29)"), `bench/FineTuneImprovementProductionScale.ts` —
  `docs/TIMEOUTS.md` ("The generation-11 signature: a whole-process
  suspension"), `test/creature/EvolveRunWatchdogSuspension_test.ts` — reviewer:
  partial — reason: the quoted 7.1.41 data rules out paging as a requirement for
  multi-second blocks that start in fitness, and it locates them in unitemised
  main-thread work. For the 7.0.62 generation-11 block, the log order excludes
  main-thread work inside fitness and leaves a whole-process suspension. The log
  cannot tell a host sleep, App Nap or a host-wide stall apart, so the cause is
  excluded in part and not identified.
- **met** — Regression test: a subprocess run whose main thread busy-loops in
  generation ≥ 2 is killed with a breach line carrying `lastHeartbeatAgeMs` ≥
  the busy duration. — evidence:
  `test/creature/EvolveRunWatchdogHeartbeat_test.ts` (lines 126 and 162: the
  busy and yielding cases, earlier PR #4140) — reviewer: missing — reason: the
  reviewer judged this diff alone and did not read that test. It is tracked at
  HEAD and passed in this run's `./quality.sh`.
- **met** — Closing evidence: a quoted breach line from a field run that
  includes the heartbeat age. — evidence: `docs/TIMEOUTS.md` quotes the
  2026-11-21 breach line `lastHeartbeatAgeMs=380135 inFlightPhase=mutation`
  (merged in #4195) — reviewer: missing — reason: the reviewer looked for the
  quote in this diff only. It is already at HEAD, and the criterion accepts a
  breach line as an alternative to the 8 GB green loop.
- **unrequested** — the `fine-tune` watchdog phase and the `fineTune=`
  `[Timing]` field — reviewer: unrequested — reason: the issue asks for
  "blocked" versus "over budget" to become a measured fact naming the phase.
  These name the largest unmeasured main-thread step found while answering the
  root-cause criterion.
- **unrequested** — `bench/FineTuneImprovementProductionScale.ts` — reviewer:
  unrequested — reason: the reproducing command behind the root-cause evidence.
  Timing belongs in `bench/`.
- **unrequested** — `test/creature/EvolveRunWatchdogSuspension_test.ts`, its
  `docs/TIMEOUTS.md` section "The generation-11 signature: a whole-process
  suspension" and its CHANGELOG entry — reviewer: unrequested — reason: they
  record the exclusion of main-thread work as the 7.0.62 cause, which is the
  "reproduced or excluded with quoted evidence" half of the root-cause
  criterion. The test is a model of the two timers and states that limit.
- **unrequested** — the "Field observation (2026-11-29)" section, the CHANGELOG
  entries and the re-wrapped `inFlightPhase` paragraph in `docs/TIMEOUTS.md` —
  reviewer: unrequested — reason: these record the quoted evidence the
  root-cause criterion asks for, and the docs a code change owes. The re-wrap is
  `deno fmt` output after `fine-tune` was inserted.

## Standards Review

<!-- vibe-standards-review inputs="diff+AGENTS.md+docs/ENGINEERING_PRINCIPLES.md" -->

- **violation** — new behaviour without a test: the `fineTune=` field in the
  `[Timing]` line was untested — evidence: `src/NEAT/NeatEvolution.ts:1558` —
  reason: fixed in this diff. The new case
  `evolve: the verbose [Timing] line itemises fineTune= between writeScores= and mutation= (Issue #4096)`
  asserts exactly one `[Timing]` line and the field order. It failed against the
  base `NeatEvolution.ts` and passes now.
- **clean** — the three edited phase-walk tests fail without the `fine-tune`
  marker. Also checked and compliant:
  - no `Deno.env` calls or source greps in `test/`, and timing kept in `bench/`.
    The new `EvolveRunWatchdogSuspension_test.ts` does touch time in two ways,
    both stated in the file. Its fixture source text reads `Date.now()` and
    waits, inside a child process, to place a stall relative to the watchdog's
    own deadlines. The test body's only timer is a 60 s `setTimeout` hang guard
    that kills a hung child, and no assertion depends on elapsed time. The one
    number asserted is the `late=` value the child prints, which is the
    behaviour under test;
  - logging goes through the Logger, with no `@std/log`;
  - `Date.now()` is used for elapsed time;
  - no WASM, UUID, semantic-version or synapse-identity change;
  - Australian English throughout.

  Optional notes, not chased: there is no `try/finally` around `ftp.make`,
  matching the `mutation` marker.

## Test Plan

- Added: two cases in `test/NEAT/EvolveBreedingPhaseMarks_test.ts`, covering the
  `fine-tune` phase order and the `fineTune=` field format. Both were red
  against the base `src/NEAT/NeatEvolution.ts` and are green at head.
- Added: `test/creature/EvolveRunWatchdogSuspension_test.ts`, two cases. The
  main-thread-work case asserts a watchdog kill (exit 137, `SIGKILL`, breach
  line, `inFlightPhase=fitness`) and no poll line. The suspension case asserts
  the same kill and that the poll's first sighting of the hard cap was at least
  2,000 ms late, over up to five attempts because the kill sometimes lands
  before the poll prints. It was checked red with the suspension string emptied
  (poll 633 ms late) and green with it.
- Edited existing tests, each only to add the new member:
  - `test/NEAT/EventLoopWatchdog_test.ts`: `"fine-tune"` is added to the
    expected `EVENT_LOOP_WATCHDOG_PHASES` list. Its equality and per-phase
    breach-name assertions are unchanged.
  - `test/creature/EvolveWatchdogWiring_test.ts`: `"fine-tune", "untracked"` is
    inserted into `GENERATION_PHASES`, where `evolve()` now announces them. The
    per-generation walk assertion for `evolveDir`, `evolveEnv` and `evolveRL` is
    unchanged, and no assertion was removed.
- Targeted run:
  `deno test -A test/creature/EvolveRunWatchdogSuspension_test.ts test/NEAT/EvolveBreedingPhaseMarks_test.ts test/creature/EvolveWatchdogWiring_test.ts test/NEAT/EventLoopWatchdog_test.ts`
  passed, 48 of 48, after the suspension test was changed to assert lateness.
  `deno fmt`, `deno lint` and `deno check` on the changed files were clean.
- Earlier full gate: `./quality.sh --rust-scorer-bin=<scratch build>` passed on
  head `013d5933`, before the suspension test and docs existed, with 10,602
  passed, 0 failed and 50 ignored. CI runs the full suite on the pushed head;
  the full gate was not re-run after the review fix, as no rust scorer is
  available on this host.
- Bench run: `deno bench -A bench/FineTuneImprovementProductionScale.ts` exited
  0 (table above).

Not done or not checked: the field attribution of the unitemised time to the
fine-tune population (it waits for a 7.1.x log carrying `fineTune=`); what
suspended the 7.0.62 process at generation 11 (host sleep, App Nap and a
host-wide stall are not told apart); the order of the poll and breach lines,
which the test leaves as a race; no 8 GB swap-backed host was available.
