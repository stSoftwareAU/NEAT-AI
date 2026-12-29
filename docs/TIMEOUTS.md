# ⏱️ Timeout Semantics — the T+15 Hard Cap

How long can an evolution run actually take? This document is the single source
of truth for the **`timeoutMinutes`** option and the **absolute hard cap** that
bounds `evolveDir` (and its siblings `evolveDataSet` and `evolveRL`).

> [!IMPORTANT]
> **The guarantee in one line:** a run configured with `timeoutMinutes = T`
> returns within **`T + min(15, T)` minutes** of wall-clock — "T+15" for any
> `T ≥ 15` — abandoning in-flight work while keeping the best creature found so
> far. A run started with `--timeout=45` therefore finishes inside the hour,
> leaving the caller time for its normal save / model check-in.

That guarantee has exactly one carve-out.

> [!NOTE]
> **The one exception: the first generation is not abandoned at the hard cap
> (Issue #3940), but has its own larger bound (Issue #4053).** The cap bounds a
> run that is _making progress_; it is not a licence to return nothing. A run
> whose first generation is merely slower than `T + grace` completes that
> generation and returns it, because coming back with `generation === 0` leaves
> an unscored population with no winner to publish. That allowance is not
> unlimited: generation 1 is bounded by `start + (T + grace + min(60, 4 × T))`
> minutes. A generation 1 that outlives that bound never settled, so it is
> abandoned loudly
> (`[Neat] First generation wedged after Ns … in-flight: <ids>`) and `evolveDir`
> returns with `generation === 0` and
> `terminationReason: "first-generation-wedged"`. Every generation after the
> first is capped exactly as described below. `evolveRL` applies the same
> first-generation bound and hard cap as `evolveDir` (Issue #4056);
> `evolveDataSet` delegates to `evolveDir`.

## 🧩 The deadlines

Evolution tracks wall-clock deadlines anchored at the run's start timestamp:

| Deadline                                                 | Value                                         | Role                                                                                                                                                                                                  |
| -------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Soft timeout** (`endTimeMS`)                           | `start + max(1, T) × 60 000 ms`               | Stops starting _new_ generations once it passes. The loop then enters the finish-up phase and waits — briefly — for in-flight discovery / training to settle so their partial results are not wasted. |
| **Over-run** (GRQ #4141)                                 | `elapsed > T × factor` (default factor `1`)   | Same generation-stop as the soft timeout, but an explicit self-termination path: the run finishes with the evolved population committed and does **not** wait for an external wall-clock cap.         |
| **Hard cap** (`hardDeadlineTS`)                          | `start + (T + grace) × 60 000 ms`             | The point of no return, **once one generation has been banked**. After that, every phase abandons in-flight work and the run returns. Nothing else is allowed to push past it.                        |
| **First-generation bound** (`firstGenerationDeadlineMS`) | `hardDeadlineTS + min(60, 4 × T) × 60 000 ms` | Bounds generation 1 only (Issue #4053). A generation 1 that merely runs late is kept past the hard cap (#3940); one that outlives this bound never settled and is abandoned loudly.                   |

The grace period is clamped:

```text
grace = min(HARD_DEADLINE_GRACE_MINUTES, max(1, T))   // HARD_DEADLINE_GRACE_MINUTES = 15
```

So the grace never exceeds 15 minutes for long runs, and stays proportionate for
short ones (a 2-minute run gets at most 2 minutes of grace, not 15). When
`timeoutMinutes` is `0`/unset there is **no** soft timeout and **no** hard cap —
the run is bounded only by `iterations`, `targetError`, `SIGTERM`, and the
external watchdog. The canonical computation lives in
[`src/NEAT/HardDeadline.ts`](../src/NEAT/HardDeadline.ts)
(`computeHardDeadlineTS`).

## 🛑 What each phase does at the hard cap

The cap is enforced cooperatively — each phase checks the absolute
`hardDeadlineTS` at its own next safe boundary and stops there. None of them
waits past it, and none of them fires until `Neat.generationsCompleted > 0`
(Issue #3940; the first-generation bound is the exception for generation 1,
Issue #4053) — `shouldAbandonInFlight` in
[`src/NEAT/HardDeadline.ts`](../src/NEAT/HardDeadline.ts) is the shared
predicate, applying the same one-generation floor
`shouldStopStartingGenerations` has always applied to the soft guard.

- **Evolve loop** — `Neat.abandonInFlightPastHardDeadline(hardDeadlineTS)` is
  the first check in the finish-up branch, and the single chokepoint the floor
  lives in. Once the cap has passed it clears `discoveryInProgress` /
  `trainingInProgress` (so the abandoned promises can never be re-awaited) and
  breaks the loop **unconditionally**, even when `finishUp()` would otherwise
  still ask for more wait generations. A stall _inside_ fitness is tracked as
  `inFlightPhase = "fitness"` so the watchdog reports `stalled in fitness`
  _while interrupting_, rather than `abandoning 0 in-flight task(s)` after the
  fact (GRQ #4141).
- **Generation loop** — the same check runs at the **top of every pass** of the
  loop, before any branch decides what to do next, so a generation that neither
  completed nor tripped the over-run predicate cannot start another one past the
  cap (GRQ #4470). The very first generation is exempt from this check, so a run
  that starts already past its cap still commits one evolved population; it is
  bounded by the first-generation bound instead (Issue #4053).
- **The generation itself** — `awaitWithinHardDeadline`
  ([`src/NEAT/HardDeadlineRace.ts`](../src/NEAT/HardDeadlineRace.ts)) bounds the
  `await neat.evolve()` itself. A discovery or training child that never settles
  can hold the resources the next generation needs; past the cap the wedged
  generation is abandoned (its late rejection swallowed), the population evolved
  so far is kept, and control returns to the caller — no hard kill (GRQ #4470).
  The abandoned generation keeps running in the background, so when its fitness
  phase returns `evolve()` checks `isRunAbandonedSince` and returns before
  anything sorts or commits `neat.population`. The result it hands back is still
  real — the champion and averages come from a sorted _copy_ of the population —
  because `evolveDir` and `evolveRL` both race `evolve()` against the same
  deadlines and adopt that champion. A generation abandoned later, while
  breeding, mutating or deduplicating, is different: nothing was committed, so
  its result is marked `constructionAbandoned` and the callers do not bank it.
  The teardown's checkpoint write (`writeCreatures`) also iterates a snapshot of
  the population taken at entry, so the checkpoint holds every member exactly
  once (Issue #4052). **Generation 1 is awaited past the hard cap, but only up
  to the first-generation bound** (Issues #3940, #4053): bounding it at the hard
  cap is what produced `keeping the 0 generation(s) already evolved`, and the
  per-task budgets below still clamp every discovery / training child to the
  cap, so a generation 1 that is merely late ends on its own. One that outlives
  the first-generation bound is abandoned with `terminationReason`
  `"first-generation-wedged"`; its in-flight training tasks are cancelled (their
  schedule-time captures under `NEAT_AI_TRAINING_TASK_CAPTURE_DIR` are kept, GRQ
  #4794) and named in the log.
- **Over-run** — independently of the hard cap, when elapsed exceeds
  `timeoutMinutes × factor` after at least one generation, the loop stops
  starting new generations and finishes with the population committed, after at
  most one more generation to merge settled training or discovery results (Issue
  #4099). This is graceful self-termination, not the hard-deadline abandon.
- **Finish-up wait** — `Neat.awaitInFlightTasks()` caps its own timeout at the
  time remaining before `hardDeadlineTS`, measured on the evolve loop's own
  clock. A never-resolving in-flight promise can therefore never wedge the wait
  past the cap, and once the wait returns instantly the loop-top check above
  ends the run instead of spinning on it.
- **Discovery** — the absolute `discoveryHardDeadlineTS` crosses the worker
  boundary (Issue #2898), so the worker clamps every per-discovery
  record/analysis deadline to the cap regardless of how long the request waited
  in the queue. The relative phase-split allocation (record vs analysis) still
  applies _inside_ that ceiling.
- **Training** — each scheduled training task carries its own absolute deadline,
  `min(now + trainingTaskTimeoutMinutes, endTimeTS, hardDeadlineTS)`, computed
  once at scheduling (Issues #2899, #4118). The worker is handed that value and
  does not re-anchor a fresh relative budget when it dequeues the task, so time
  spent queueing cannot renew it. On the native `trainDir` trainer the deadline
  is forwarded to the engine only when the engine can enforce it (Issue #4119);
  see
  [the native trainer and the per-task deadline](#-the-native-trainer-and-the-per-task-deadline-issue-4119).
  Predictive coding, which the native trainer never had, was removed from
  NEAT-AI in 9.0.0, so `trainDir` no longer has a predictive-coding refusal.
- **Discovery replay** — `DiscoveryReplayQueue.scheduleReplay()` refuses to
  start a replay once the cap has passed, and
  `waitForCompletion(hardDeadlineTS)` drops any queued replay and signals the
  in-flight one to abort cooperatively at its next candidate boundary (Issue
  #2901).
- **Post-loop teardown** — everything that happens _after_ the loop breaks is
  bounded too (GRQ #4472): see
  [the next section](#-the-post-loop-teardown-is-bounded-too-grq-4472).

In every case the **partial results already gathered are kept** and the **best
creature found so far is loaded onto the caller's creature**, `creatureStore` is
written, and the run returns its normal `{ error, score, generation, time }`
summary. The cap costs you only the _unfinished_ work, never the finished work.

## Cooperative generation construction

Breeding, mutation, deduplication and fine-tune share the run's abandonment
epoch. Main-thread breeding yields to the event loop before parent selection and
crossover. The worker path checks admission before dispatch and discards a reply
received after abandonment, before loading it or reading its parents.

Mutation yields inside each creature's batch, between operators and before batch
repair and finalisation. Initial population seeding uses the same cooperative
mutation path. Deduplication yields during population registration, replacement
retries and fallback mutations. A generation constructs and deduplicates its
next population privately, then publishes it after checking abandonment again. A
late breeding completion uses the private scored champion snapshot rather than
reading population members that teardown may already have disposed.

Fine-tune (`FindTunePopulation.make`) uses the same scheduler. It yields on
entry, and again before each sub-step of each pairing, re-checking admission
each time (Issue #4316). The sub-steps are: the compaction (both variants are
computed in one sub-step, whose core call runs in a pool worker); each accepted
candidate's `fix()`, exact-zero finalisation (only when the candidate carries
alignment probes), memetic prune and UUID hash; and each `tuneRandomize` attempt
inside `fineTuneSteps`. The watchdog's operation names the sub-step about to
run: `operation=fine-tune-compact`, `fine-tune-tune`, `fine-tune-fix`,
`fine-tune-exact-zero`, `fine-tune-prune` or `fine-tune-uuid`. Once per
generation, before the pairings, the memetic restore is reported as
`operation=fine-tune-restore`. Each sub-step on its own is still synchronous: a
single `fix()` holds the thread for its whole run, and a stall inside one is
named by its label.

The compaction's core call runs in a pool worker (Issue #4316), chosen from the
workers with no long task and no discovery in flight. `fine-tune-compact` covers
building the request and, after the answer, loading the candidates; when no
worker can take it, it covers the whole compaction, inline on the main thread.
While fine-tune waits for the worker the operation reads
`operation=fine-tune-yield`, and the wait ends when the generation is abandoned
or the end time passes (the worker's late answer is dropped). A failed worker
compaction is logged at error level and that fine-tune goes on without
compaction candidates.

Fine-tune stops admitting sub-steps once the generation is abandoned past the
hard deadline, or once the run's soft end time (`timeoutMinutes`, `endTimeTS`)
has passed. Candidates already accepted are kept and the generation finishes. At
the end time, fine-tune logs `[Neat] fine-tune reached the run's end time` with
the number of candidates kept. On abandonment the generation returns straight
after fine-tune, before parent selection and breeding, and its uncommitted
changes are discarded. The pairings of the generation's fittest creature share
one compaction of it, so `fine-tune-compact` costs time only at the first of
those pairings. While the thread is yielded the operation reads
`operation=fine-tune-yield`. Waiting for a worker holds nothing, so a stall line
naming it means that something else held the thread, or the structured clone of
a compaction request or answer. That clone runs on the main thread under this
label, and it is short.

The fine-tune of a training result (backtracked then forward, popSize 1) yields
before each sub-step in the same way and shares one compaction, run in a pool
worker in the same way (Issue #4316). Its operations are reported as
`training-fine-tune-…` (including `training-fine-tune-yield`) under whatever
phase the run is in; when the fine-tune ends, the operation the run had last
reported is published again, so a wait such as `await-breeding` keeps its name.
It stops admitting sub-steps by the same rule, on abandonment or once the run's
end time has passed. At the end time the training result is still recorded, with
whichever variants were made; if the fine-tune was cut short and made none, a
higher training error is not counted as a regression.

At these boundaries, a run-scoped scheduler yields on entry and once 10 ms have
elapsed since its last task turn; short operations share a task turn.
Abandonment is checked at every boundary, including those inside a time slice.
An individual operator, repair, serialisation or hash is still synchronous. The
independent watchdog remains the final backstop for a single operation that
blocks the loop. The first-generation allowance is unchanged: **T=6 means 36
minutes for generation 1, followed by the five-minute watchdog margin**, not a
six-minute kill.

Before instrumented construction operations, `getLogger().debug()` receives an
`[EvolutionWork]` line with the operation, generation, progress and topology
size where available. A creature's whole turn to mutate, repair included, is one
operation, labelled with its operators, such as
`mutation-operator:SUB_NODE+MOD_BIAS`; compilation, parent selection,
compatible-father construction, serialisation and hashing have separate labels.
The latest detail is also stored in shared memory. The watchdog appends
`activeOperation=` to its breach line, even if the main thread cannot deliver a
message or finish its timing report. A phase without detail clears the operation
to `untracked`. The detail is limited to 255 characters and control characters
are replaced with spaces.

For diagnosis, retain the breach line and debug operation lines, the seed
creature, random seed and mutation configuration.
`bench/GenerationSynchronousProfile.ts` profiles the individual operations on a
seeded synthetic creature:

```sh
deno run -A bench/GenerationSynchronousProfile.ts 9600
```

Bound that diagnostic process externally (`timeout` on Linux, `gtimeout` from
coreutils on macOS). Synthetic timings do not identify the blocking operation in
a field creature with a different topology or configuration. Exit 137
accompanied by the watchdog breach line records its SIGKILL; it is not evidence
of an OS OOM.

## 🧹 The post-loop teardown is bounded too (GRQ #4472)

Breaking out of the generation loop on time is only half of returning control to
the caller. After the loop breaks, `evolveDir` still has to terminate every
worker, drain the background replay queue, restore the champion and write the
checkpoint — and before GRQ #4472 each of those steps could block indefinitely.
A GRQ-22 `location` child was silent for ~2.5 h, which was equally consistent
with a wedge in the teardown as with one in the loop.

[`src/creature/BoundedEvolveTeardown.ts`](../src/creature/BoundedEvolveTeardown.ts)
is the single teardown shared by `evolveDir` and `evolveRL`. It runs three
steps, in this order (with a short naming pass between steps 2 and 3, described
after the list):

1. **Persist first.** The `creatureStore` write and then the champion restore
   run _before_ anything that can block, so the evolved improvement is on disk
   even in the worst case. The write comes first because the caller is itself a
   population member: restoring first would overwrite its committed genome in
   the checkpoint (Issue #4239). A failing write is logged and re-thrown — never
   swallowed — but only after the workers are down, so a failed checkpoint can
   neither hide nor leave a live pool behind.
2. **Terminate workers, on a budget.** A handler that throws, or one whose
   `terminate()` never settles, is detached and named in the log instead of
   waited on. Before this, one unguarded `terminate()` throw skipped the drain,
   the champion restore **and** the checkpoint write.
3. **Drain the replay queue, on a budget.** The queue's own cap only stops it
   starting _another_ replay, so a replay already in flight when the drain
   begins could outlive the cap entirely. The drain now ends no later than
   `max(hardDeadlineTS, now) + budget`; when it expires the in-flight replay is
   signalled to abort (`abandonInFlightReplay()`) and left running. An uncapped
   run (`timeoutMinutes` unset) keeps the unbounded Issue #1509 wait — with no
   deadline there is nothing to be late for.

Between steps 2 and 3, once the workers are down, a training or discovery task
still in flight (an interrupted SIGTERM stop breaks the loop before any abandon
runs) is logged by task ID as abandoned, and any completed result that was never
merged — including one that settled while the persist was awaiting — is logged
by task ID as discarded (Issue #4099). Neither is part of the evolved state, so
neither gates the persist. A run whose generation throws never reaches this
teardown; its failure cleanup (Issue #4072) makes the same two calls after
terminating the workers, so those tasks are named there too.

On a normal finish, `finishUp()` also checks `trainingComplete` and
`discoveryComplete`, even when neither in-progress map contains work. A queued
result keeps the loop open for another generation to process it. In `evolveDir`
and `evolveRL`, the over-run guard trips at the same instant the time budget
ends the last generation, so it fires on every run that ends on its time budget.
When it stops new generations while a mergeable result is still queued (a
training result with a finite error, or any discovery result), the loop runs
exactly one more `evolve()` to merge and commit it, so a training result gets
its `Training <id> completed` line and reaches the population and creature store
(Issue #4099). A failed training task, queued with a non-finite error that
`processCompletedResults()` skips, does not claim the pass and is left for the
teardown. `Neat.claimOverrunMergePass()` grants that pass at most once per run
and logs
`[Neat] Over-run stop: running one more generation to merge N settled result(s) (training: T, discovery: D) before finishing`.
The pass is still bounded by the hard deadline like every generation: if the
hard cap passes during it, the generation is abandoned and its merged tasks are
logged as discarded. A result that settles after the merge pass, or on a
hard-deadline or interrupted (SIGTERM) stop, is not merged; the teardown names
it as discarded rather than extending the run to re-score it.

A discovery or replay creature that `processCompletedResults()` already merged
into a generation the hard deadline then abandons (Issue #4050) has left
`neat.discoveryComplete` and the replay queue, so this teardown cannot see it.
`evolve()` logs it itself, as a warning, by discovery ID or replay key:
`Discovery <id> discarded: generation abandoned past the hard deadline` (Issue
#4115). A result already merged by `evolve()` has left `trainingComplete`, so
the `trainingComplete` scan above cannot see it. When the hard deadline abandons
that generation before it commits (Issue #4050), the generation's trained
creatures are dropped with it, and each task is logged
`Training <id> discarded: generation abandoned past the hard deadline` exactly
once (Issue #4107). `processCompletedResults()` records the merged IDs, with
each result's duration, on the `Neat` instance (`mergedUncommittedTrainIDs`).
The `Training <id> completed after <duration>` line is not written at merge
time: the commit (`Neat.commitMergedTraining()`) logs it for each recorded task
and clears them, so an abandoned or failed generation's task is logged only as
discarded and never carries both lines (Issue #4099). Two places name what is
left, and whichever runs first clears the map:

- the abandoned branch of `evolve()`, when the abandoned generation reaches its
  commit guard;
- `discardUnprocessedResults()` in the teardown's step 2b. In `evolveDir` the
  abandoned `evolve()` often never gets there: it waits at
  `await breedingPromise` on breed requests queued on the run's own workers, and
  the teardown terminates those workers, which drops the requests unsettled (GRQ
  #4489). A merged task whose generation threw before committing is named here
  too, with the reason `its generation ended before it committed`. If the
  generation threw part-way through `processCompletedResults()`, the task can
  still be queued in `trainingComplete` as well; it is named once, by this line,
  and its queued entry is not named again.

Only the training results merged in that generation are named. The IDs are
recorded as the results are merged, not read from creature tags, because a
discovery or replay creature built from a trained fittest keeps that earlier
task's `trainID` tag.

Issue #4061 narrows what the restore step may hand back. Each entry point
(`evolveDir`, `evolveRL`) validates the caller's creature on entry (Issue #4078)
and then snapshots it. A caller with fewer than `input + output` neurons, or one
that fails `validate()`, is rejected with a `ValidationError` before any signal
listener, worker or population is registered or built, and is left untouched.
The restore (`restoreEvolveChampion` in
[`src/creature/EvolveTeardown.ts`](../src/creature/EvolveTeardown.ts)) loads the
champion only when it is usable: at least `input + output` neurons, and
`validate()` passes. Otherwise it puts the caller's original genome back from
the snapshot, logging a warning when it rejected a champion (a run that adopted
no champion restores silently). The restore runs in the teardown's persist step
and is also attempted when the generation loop rejects, preserving the original
error. The entry snapshot is released on both success and failure. Because the
caller was validated on entry, the snapshot is always usable: the "neither copy
is usable" throw is only a backstop for a snapshot damaged after entry. It
throws and leaves the caller as it is rather than load a broken creature. A
generation abandoned past the hard deadline that finishes after the run has
moved on no longer disposes the previous population at commit; it logs a warning
instead, because that population can still hold the caller's creature.

Issue #4072 covers the failure path, which the teardown above does not. Each
entry point's outer `finally` removes its SIGTERM listener on every exit, and
`evolveRL` also removes its abort listener, so a run that throws no longer
swallows a supervisor's SIGTERM. When the run fails before the success path's
teardown has completed, that `finally` also terminates the `WorkerHandler`s
(`evolveDir`) or the `EpisodeWorkerPool` (`evolveRL`, when one was created),
names the tasks the run leaves behind (`abandonInFlightAtTeardown()` for those
in flight, then `discardUnprocessedResults()` for results queued but never
merged), disposes the population except the caller's creature, disposes the
champion and releases the process-global evolve caches. Each of those cleanup
steps is isolated: an error is logged and never replaces the error that caused
the failure, which still propagates to the caller. The Issue #4061 restore still
runs first, before the population is disposed. The success and failure paths
release the same resources; the failure path differs only in running that
release when the success teardown has not completed.

The budget defaults to `DEFAULT_TEARDOWN_STEP_BUDGET_MS` (5 s) per step. The
teardown always emits **one summary line** naming what it left behind, so the
gap between a child's last log line and its exit is diagnosable rather than
silence:

```text
[evolveDir] teardown complete: 3 worker(s) terminated, 1 detached; replay queue
abandoned still-running — the process may stay alive until the detached work ends
```

> [!WARNING]
> **Returning from `evolveDir` and exiting the process are separate steps.** A
> worker blocked in a synchronous native call can outlive `Worker.terminate()`.
> Scheduled native training now awaits its FFI call, so its quarantine does not
> hold the worker thread in that blocking call (Issue #4126). This does not
> cancel in-process native computation or fix native deadline overruns. Other
> synchronous native calls can still hold a worker thread.
>
> A worker busy in synchronous JavaScript/WASM or native code is not reaped by
> `Worker.terminate()`. Re-measured on 2026-11-13 with Deno 2.9.8 on Linux, a
> main module that spawns a worker running `while (true) {}`, calls
> `terminate()` and then falls off the end **never exits** (killed at a 20 s
> timeout). This still applies to the synchronous calls above. A caller that
> must guarantee its own exit should opt into `exitOnUnreclaimableWorkers` or
> call `Deno.exit()` after `evolveDir` resolves, rather than rely on natural
> exit.
>
> Teardown reports unanswered tasks conservatively, even for asynchronous
> training that can terminate. The optional `exitOnUnreclaimableWorkers` guard
> remains available; see
> [Process does not exit](troubleshooting/PROCESS_DOES_NOT_EXIT.md).

## 🤝 Cooperative return vs. forced abandon (Issue #3166)

A task asked to stop should **return on its own** within a small bounded grace
window — a _forced abandon_ is the failure mode, not the design. Two behaviours
keep the "Abandoning stuck training task(s)" force-cleanup path from firing in
normal runs:

- **A bounded grace cycle before force-abandon.** When the soft timeout passes,
  a worker that has hit its own per-task deadline has already returned
  cooperatively, but its result is still to be handled. `Neat.finishUp()` grants
  **one** grace cycle after the wall-clock deadline passes, during which
  `awaitInFlightTasks()` drains settled promises, so a cooperatively-returning
  task is not mislabelled "stuck" and force-abandoned the instant the deadline
  passes. A trained result is fine-tuned over several event-loop turns (Issue
  #4316), so one cycle may not be enough: its task is kept, with a deadline of
  `Infinity`, until the result is recorded or the hard deadline passes.
  Genuinely stuck tasks (whose promise never settles) are still abandoned — by
  the per-task stuck-task watchdog (`abandonStuckTrainingTasks`, Issue #3053)
  and, as a final backstop, on the next cycle after the grace. That next cycle
  abandons only tasks with no per-task deadline (none recorded, or `0` because
  neither a run timeout nor `trainingTaskTimeoutMinutes` is set), tasks past
  their own deadline + `TRAINING_TASK_WATCHDOG_GRACE_MS` (30 s), or every task
  once the hard deadline has passed; a task still inside its own window is
  waited on (Issue #4207), so a trainer that is about to return is not
  cancelled, and so is an answered task whose result is being fine-tuned. The
  run still finalises within a bounded window.
- **Sub-second training budgets are rejected, not silently run.**
  `scheduleTraining` computes each task's effective budget
  (`min(relative budget, endTimeTS, hardDeadlineTS) − now`, the earliest of the
  run's wall-clock end and hard deadline) up front. When that budget is below
  `MIN_TRAINING_BUDGET_MS` (1 s) the task is **skipped and flagged** with a
  warning rather than dispatched to a worker that could only "time out" in
  milliseconds. This surfaces mis-scaled budgets (the GRQ-16 run saw 16–93 ms
  budgets) and stops burning a worker slot near the hard deadline on a no-op.
  That deadline is the task's single, immutable deadline (Issue #4118): it is
  the value handed to the worker as `hardDeadlineTS` and the value the
  stuck-task watchdog records, so time spent queueing or setting up cannot renew
  the budget. The pure helpers `computeEffectiveTrainingBudgetMs` and
  `isTrainingBudgetTooSmall` live in
  [`src/NEAT/PerTaskTrainingTimeout.ts`](../src/NEAT/PerTaskTrainingTimeout.ts).

## 🧟 Abandoning a task means cancelling it (GRQ #4489)

Abandoning used to mean _forgetting_: the watchdog dropped the UUID from
`trainingInProgress` / `trainingDeadlines` and the worker request stayed in
flight, unsettled, for the rest of the run. Nothing else could settle it — the
worker was the only thing that could answer, and a wedged worker never does. On
the GRQ fleet that produced runs of `scheduled=12 completed=0` where every task
reported `outcome=abandoned … reason=watchdog-abandoned` with no error, no
timing and no partial result, and the same wedged worker was then handed the
next creature.

Every abandon path now settles the work as well as the bookkeeping:

- `WorkerHandler.trainTracked()` returns the dispatched `taskID` alongside the
  response promise, so the task is addressable.
- `Neat.trainingTasks` maps each unanswered creature UUID to that
  `{ worker, taskID }` handle.
- `abandonStuckTrainingTasks`, the finish-up "Training timeout reached" clear
  and `abandonInFlightPastHardDeadline` all call `WorkerHandlerBase.cancelTask`,
  which rejects the task promise with a
  [`WorkerTaskCancelledError`](../src/workers/WorkerTaskCancelledError.ts)
  naming the task, the worker, the elapsed time and the reason. NEAT's normal
  training-failure path reports it per task.
- A worker with an unanswered training request past its deadline and grace is
  **quarantined**: it is marked unhealthy (skipped by `WorkerPool` selection)
  and terminated, because handing a wedged isolate the next creature just buys
  another stuck task.
- A worker `error` / `messageerror` event _after_ init no longer vanishes; it
  fails that worker's in-flight tasks with the crash as the cause and
  quarantines it.
- When every selectable worker is busy, `WorkerPool` selection now picks the
  worker with the least in-flight load (queue size plus `getPendingTaskCount()`,
  ties to the first) instead of ranking an always-empty queue.
  `scheduleTraining` and `scheduleDiscovery` therefore spread extra tasks across
  the heavy workers rather than piling them onto the first one (Issue #4095).
- A labelled task (a training or discovery task, labelled with the creature uuid
  passed to `trainTracked` / `discover`) that fails because its worker was
  quarantined now carries its **own** label in its `WorkerTaskCancelledError`
  reason, and records its observed state: queued, running, native-returned or
  finalised but undelivered (queued when no execution report was received). The
  quarantine cause is retained. Other request kinds (evaluate, score, ...) are
  unlabelled and keep the quarantine reason unchanged.

A response that arrives after its task was cancelled is logged and discarded —
never asserted on, since an assertion inside the worker's message listener would
escape as an uncaught error.

## 🧠 The native trainer and the per-task deadline (Issue #4119)

A training task that runs through the native `trainDir` trainer
(`neat_ai_backpropagation`, from
[NEAT-AI-Backpropagation](https://github.com/stSoftwareAU/NEAT-AI-Backpropagation))
receives the same immutable per-task deadline as one that runs on the TypeScript
loop (see
[What each phase does at the hard cap](#-what-each-phase-does-at-the-hard-cap)).
Whether the engine can enforce that deadline depends on its version, so NEAT-AI
probes the engine before it sends anything.

**The probe.** NEAT-AI asks the library for its capabilities through the FFI
symbol `neat_backprop_capabilities()`. `trainDir` has no other backend since
Issue #4241. An engine is **deadline-capable** when it advertises
`capabilities.deadline.version` `== 1`. That is NEAT-AI-Backpropagation issue
#214, in crate 0.1.50 or later. The native ABI version stays `1`.

What happens next depends on the probe:

1. **Legacy engine (no `deadline` capability, for example 0.1.49 or earlier).**
   The task gets no `deadlineEpochMs` field, so the trainer runs to the end. A
   run that returns after its deadline comes back without a compacted copy, and
   skips exact-zero finalisation. NEAT-AI logs a warning, once per backend, that
   the native deadline is **not enforced**. The stuck-task watchdog is the only
   stop: the task's deadline plus `TRAINING_TASK_WATCHDOG_GRACE_MS` (30 s). A
   wedged native call still ends in cancellation and quarantine (see
   [Abandoning a task](#-abandoning-a-task-means-cancelling-it-grq-4489)).
2. **Deadline-capable engine.** The task's effective deadline (the earlier of
   `endTimeTS`, `hardDeadlineTS` and now + `trainingTimeOutMinutes`, whichever
   are set, computed once when training is set up, floored to whole
   milliseconds) is what is forwarded. Backend selection, queueing and fallback
   never restart it. The trainer is cooperative: it stops within an epoch, not
   only between epochs, and returns OK with `timedOut: true` and the best
   creature found so far. That is the weights learned from the accepted partial
   epochs, or the input when no progress was made. A full-measure stop is scored
   like any other trained result and is **not** guaranteed to beat the
   incumbent. A running 32-record batch or scorer process is not interrupted.
3. **Measures.** The trainer reports its baseline and best measure as `full`,
   `partial` or `unmeasured`. A `partial` measure is the mean over only the
   first N records, so it is **not** comparable to a full-corpus figure. The
   `TrainingResult` returned by `trainDir` gains two optional fields, set by the
   native path only: `timedOut` and `bestMeasure`. Its `error` depends on the
   measure:
   - `full`: `error` is the trainer's best MSE.
   - `partial` or `unmeasured`: NEAT-AI does **not** invent a score. `error`
     carries forward the creature's own pre-training error (the `error` tag, or
     the `untrained-error` tag the worker dispatch sends instead). If neither
     tag holds a finite number, `error` is `NaN`, which the scheduler already
     treats as a failed (unusable) training result.

   For a partial or unmeasured timeout with a usable carried error, the
   scheduler queues weights unscored for the next generation's fitness pass. It
   skips `calculateScore`, regression checks, fine-tune variants and
   regression-tracker updates, and closes the gain-log event as `trained`
   without `scoreAfter` or `errorAfter`.

   When the trainer stops a run at its deadline (`timedOut: true`), finalisation
   runs none of the synchronous, uninterruptible stages (core's
   synthetic-synapse compaction, the exact-zero pass, `compactUnused` or
   `compactVariants`), however much time is left (Issue #4394). On creatures of
   13,000 or more neurons a single stage has been measured at 55-110 s, longer
   than the 30 s grace.

   - **No completed epoch and unchanged weights:** the input creature is
     returned as it arrived, with the carried error. It is not reloaded, pruned
     or compacted, and its newborn-grace tags are not aged.
   - **Otherwise:** the trained weights are returned without a compacted copy.
     An edge the update left at exact zero stays until the main loop's mutation
     or breeding pass finalises it. Synthetic synapses still near zero are
     dropped directly.
   - The `Training <ID> stopped by the native deadline (...)` info line ends
     with `; returning the input creature` or
     `; returning the trained weights without a compacted copy`.

   A run that finishes in time is finalised in full while its deadline has not
   passed. Rust checks the deadline before each unbounded stage, the last one
   being validation of the compacted copy. If the deadline has passed before
   that validation starts, no further stage starts and the trained creature is
   returned without a compacted copy, even if compaction had just succeeded
   (Issue #4489). If the deadline passes during validation, the compacted copy
   is still returned. A stage that has already started is not interrupted, so it
   can still overrun. A run that returns from the engine after its deadline runs
   no finalisation stage except dropping synthetic probes, and its info line
   says
   `reached its deadline before finalisation; returning the trained weights without a compacted copy`.
   In both cases `timedOut` stays false: it means that the engine itself stopped
   the run. If a timed-out run's finalisation ends after the deadline plus
   `TRAINING_TASK_WATCHDOG_GRACE_MS`, NEAT-AI logs a
   `settled after the watchdog window` warning.

   A timeout before any full epoch is therefore an explicit, supported outcome.
   So is an already-expired deadline: the trainer returns phase `start`,
   unmeasured, with the weights unchanged.

4. **Expired before the request.** A request whose `hardDeadlineTS` has already
   expired goes to the trainer like any other (Issue #4241). A deadline-capable
   trainer returns at once as in point 3, so a routine end-of-run timeout is not
   a worker error.
5. **Result source.** The result is the FFI response. A deadline-capable engine
   whose response misses the new fields, or is inconsistent (for example a
   number for a `partial` measure), is **rejected** with an error that names the
   field. There is no TypeScript or WASM fallback.
6. **Preflight.** `scripts/check_native_backprop_train.ts`, run by
   `./quality.sh` before the tests, reports the deadline capability. A malformed
   capability payload fails it. A legacy library is a warning.

```mermaid
flowchart TD
    S["Training task scheduled<br/>hardDeadlineTS fixed once"] --> P{"Engine advertises<br/>deadline capability v1?"}
    P -- "no: legacy engine" --> L["No deadline field or flag, runs to the end<br/>late return: no compacted copy<br/>warn once per backend: not enforced"]
    L --> LW["Stuck-task watchdog is the only stop<br/>(deadline + 30 s grace)"]
    LW --> LC["Wedged call: cancelled, worker quarantined"]
    P -- "yes" --> F["Forward effective task deadline<br/>deadlineEpochMs"]
    F --> R{"Result"}
    R -- "fields missing or inconsistent" --> X["Rejected, error names the field<br/>no TypeScript or WASM fallback"]
    R -- "OK, timedOut true or false" --> B{"bestMeasure"}
    B -- "full" --> FE["error = trainer's best MSE"]
    B -- "partial or unmeasured" --> T{"Finite pre-training<br/>error tag?"}
    T -- "yes" --> TE["error = pre-training tag"]
    T -- "no" --> NE["error = NaN<br/>failed, unusable training result"]
    FE --> V["Normal validation and evaluation"]
    TE --> U["Queue weights unscored for next fitness pass<br/>no fine-tuning or regression-tracker update"]
```

The compatibility matrix below records what each engine and request combination
does. "Deadline sent" means the `deadlineEpochMs` field is passed.

| Engine                                                  | Advertises `deadline` v1 | Deadline sent             | Stop when the deadline passes     | Result read from | Outcome                                                                                                                 |
| ------------------------------------------------------- | ------------------------ | ------------------------- | --------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Legacy, 0.1.49 or earlier                               | No                       | No                        | Stuck-task watchdog only (+ 30 s) | FFI response     | Runs to the end; if late, no compacted copy. Warns once per backend: not enforced. Wedged call: cancelled, quarantined. |
| Deadline-capable, 0.1.50 or later                       | Yes                      | Yes, as `deadlineEpochMs` | Trainer stops within an epoch     | FFI response     | OK with `timedOut`, the best creature so far, and `bestMeasure` / `error` as in point 3.                                |
| Deadline-capable, new fields missing or inconsistent    | Yes                      | Yes                       | Not applicable (result rejected)  | FFI response     | Rejected with an error naming the field. No fallback.                                                                   |
| Any engine, deadline already expired before the request | As the rows above        | As the rows above         | As the rows above                 | FFI response     | Sent like any other request (Issue #4241). A deadline-capable trainer returns phase `start`, weights unchanged.         |

## 🧾 Which backend ran, and whether a deadline was sent (Issue #4146)

Every training task writes one `[training-backend]` line at info level,
**before** its native call, so a task that later hangs already has it in the
log:

```text
[training-backend] task=<ID> backend=ffi deadlineSent=<yes|no> capability=<version|none>
```

- `task` is the task's `setup.ID`, the 8-character creature id.
- `backend` is always `ffi`, the in-process `libneat_ai_backpropagation`.
  `trainDir` has had no other backend since Issue #4241; older logs may show
  `cli` (the retired spawned binary) or `wasm` (the retired TypeScript / WASM
  and predictive-coding paths). A request the library cannot take is refused
  before this line, so it writes none.
- `deadlineSent` is `yes` when the request carried the deadline
  (`deadlineEpochMs`), and `no` otherwise: a legacy engine or no timeout.
- `capability` is the `deadline` capability version the engine advertised (`1`
  for a deadline-capable engine), or `none` when it advertised none.

A training task runs in a pooled worker, whose console the parent cannot see.
The worker therefore relays the line to the parent, and the **parent's logger**
writes it. The once-per-backend `[NEAT-AI] trainDir using ...` lines and the
legacy-deadline warning take the same route. A `deadlineSent=no` line means the
engine was never sent a deadline, so only the stuck-task watchdog can stop it.

Each task also writes two `[training-phase]` lines at info level, after the
backend line.

```text
[training-phase] task=<ID> phase=<native-returned|finalised> timedOut=<yes|no|unknown> msFromDeadline=<integer|none>
```

- `native-returned` is written as soon as the native call returns, before the
  response is parsed or packaged.
- `timedOut` is the response's outcome. On the `native-returned` line it is
  `unknown` when the engine did not report it (a legacy library). On the
  `finalised` line it is always `yes` or `no`, taken from the packaged summary,
  never `unknown`.
- `finalised` is written when packaging and any compaction finish, just before
  the result is returned.
- `msFromDeadline` is wall-clock now minus the task deadline, in whole
  milliseconds (negative means before the deadline). It is `none` when the task
  has no deadline.

A native call that throws writes no phase line: the task fails with its error.

Like the backend line, these lines reach the parent's logger through the worker
relay. Read them as follows:

- A `[training-backend]` line with no `native-returned` line means the native
  call had not returned, or it threw. The task's error, if any, says which.
- A `native-returned` line with no `finalised` line means the task hung after
  the native call returned: in parsing, packaging or finalisation.

The parent also receives structured execution reports keyed by worker request
ID. If a synchronous discovery FFI call is executing when the watchdog fires,
the cancellation names that discovery UUID and native symbol. It does not
attribute the isolate stall to a queued training request. A training result
observed as `finalised` inside its window is described as undelivered, rather
than as a training deadline overrun. Discovery's `[discovery-native]` records
carry separate call IDs, so overlapping asynchronous work does not overwrite the
synchronous blocker. Without an execution report, the watchdog describes the
execution state as unconfirmed. Settled requests discard late reports and
responses.

To protect delivery, discovery's GPU probe, recording, ranking, record reads and
Parquet merging are awaited off the isolate's event loop. New training avoids a
worker with discovery in flight whenever another healthy worker exists,
including across the fast and heavy pools. Training can borrow an idle fast
worker when allowed, or wait until a worker is eligible. Deferred dispatch does
not consume the creature's once-per-run training opportunity.

## 🔀 How the deadline propagates

```mermaid
sequenceDiagram
    autonumber
    participant Caller
    participant evolveDir
    participant Neat
    participant Worker as Discovery/Training worker
    participant Replay as DiscoveryReplayQueue

    Caller->>evolveDir: evolveDir(timeoutMinutes = T)
    Note over evolveDir: start = now()<br/>endTimeMS = start + T·60s<br/>hardDeadlineTS = start + (T + min(15,T))·60s
    evolveDir->>Neat: new Neat(... hardDeadlineTS ...)

    loop each generation
        evolveDir->>Neat: abandonInFlightPastHardDeadline(hardDeadlineTS)<br/>(top of every pass — GRQ #4470,<br/>no-op until 1 generation is banked — #3940)
        Neat->>Worker: scheduleDiscovery<br/>(carry hardDeadlineTS)
        Neat->>Worker: scheduleTraining<br/>(carry the task deadline, fixed at schedule time)
        Worker-->>Worker: discovery clamps per-discovery deadline to min(local, hardDeadlineTS)
        Worker-->>Worker: training clamps to the deadline it was handed (no re-anchor)
        Neat->>Replay: scheduleReplay(... hardDeadlineTS ...)
        alt generation 1 (nothing banked yet)
            evolveDir-->>evolveDir: awaited past the cap up to the first-generation bound (#3940, #4053)
        else generation 1 outlives the first-generation bound
            evolveDir-->>evolveDir: abandon it, log in-flight ids, return terminationReason first-generation-wedged (#4053)
        else the generation wedges behind a child that never settles
            evolveDir-->>evolveDir: awaitWithinHardDeadline → abandon it at the cap,<br/>keep the population evolved so far
        end
    end

    Note over evolveDir,Neat: soft timeout passes → finish-up phase
    evolveDir->>Neat: abandonInFlightPastHardDeadline(hardDeadlineTS)
    alt now > hardDeadlineTS
        Neat-->>Neat: clear discoveryInProgress + trainingInProgress
        Neat-->>evolveDir: true → break the loop
    else still before the cap
        evolveDir->>Neat: awaitInFlightTasks() (capped at hardDeadlineTS)
    end

    Note over evolveDir: bounded teardown (GRQ #4472)
    evolveDir-->>evolveDir: 1. load best creature + write creatureStore
    evolveDir->>Worker: 2. terminate() — budgeted, detach what will not stop
    evolveDir->>Replay: 3. waitForCompletion(hardDeadlineTS) — budgeted
    Replay-->>Replay: drop queued replay, abort in-flight at next boundary
    evolveDir->>Caller: teardown summary line, then return
```

The data flow, in one line:

```text
evolveDir → Neat.hardDeadlineTS → scheduleDiscovery / replay queue → worker clamps
evolveDir → Neat.hardDeadlineTS → scheduleTraining → task deadline (fixed once) → worker and watchdog
```

## 🛰️ The external watchdog is unchanged

The T+15 hard cap is an **in-process** guarantee. The external watchdog — for
example GRQ's 3-hour `max-task-hours` — remains the independent backstop and is
**unchanged** by any of this. The cap exists so that, in the normal case, a run
finishes and checks its model in _well before_ the watchdog ever has to fire;
the watchdog only catches pathological situations (a wedged process, a deadlock
outside the cooperative checkpoints) that an in-process deadline cannot reach.

Like every in-process bound, the cap only fires while the run's main event loop
yields. The subsection below explains what that means for a caller and how to
bound each run from outside the process.

### 🧱 The event-loop limit and the caller-side per-loop kill (Issue #4068)

**Why the in-process bounds cannot always fire.** The T+15 cap, generation 1's
bound and the bounded teardown all run on the run's main event loop.
`awaitWithinHardDeadline` in
[`src/NEAT/HardDeadlineRace.ts`](../src/NEAT/HardDeadlineRace.ts) polls its
deadline with `setInterval` on that loop, and a timer callback runs only when
the loop is free. If the main thread is blocked in a synchronous loop, or the V8
heap is thrashing in garbage collection, the poll never runs, and the run
outlives every in-process bound. A loop that never yields is the #4060 failure
mode: loop-2 runs at T = 4 and T = 5 went silent for about two hours against a
24- or 30-minute first-generation bound, until the caller's stale window ended
them. The code that blocked the loop there is not yet identified; the Issue
#4069 reproduction
[excluded GC thrash](troubleshooting/MEMORY.md#-silent-single-worker-generation-gc-thrash-excluded-issue-4069).
The [event-loop watchdog](#-the-event-loop-watchdog-primitive-issue-4066)
(#4066, armed by #4067) keeps its deadline in a Worker, which has its own event
loop and its own timer. At breach it writes one stderr line and SIGKILLs the
whole process.

**Recognising the watchdog kill.** A run the watchdog ends exits with status
**137** (128 + `SIGKILL`) and returns no `terminationReason`. The stderr line
just before the exit says which bound was breached:

| Exit | stderr line contains                                             | What happened                                                                 | Report it as                                    |
| ---- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------- |
| 137  | `First generation wedged after <s>s … — first-generation-wedged` | Generation 1 was still running (generation counter 0) past its bound + margin | `first-generation-wedged`                       |
| 137  | `Run wedged after <s>s at generation <n>`                        | `<n>` generations had completed and the run was past its re-armed deadline    | a wedge past the hard cap                       |
| 137  | neither line                                                     | A `SIGKILL` from elsewhere: the caller's own kill, the OOM killer, a host cap | whatever the caller's own records say killed it |

Neither breach line is a generic crash or an out-of-memory kill. Report exit 137
plus the first line as `first-generation-wedged`, and exit 137 plus the second
line as a wedge. When the loop does yield, the in-process bound fires first,
because the watchdog deadline is that bound plus the margin (for the re-armed
watchdog, the bound is the later of the hard cap and the moment generation 1
completes). The run then returns normally with `terminationReason` set, and
there is no exit 137. A `SIGKILL` skips in-process cleanup (checkpoint flush and
SIGTERM teardown), so a run killed this way has persisted only what it had
already written.

**The caller-side per-loop hard kill.** As defence in depth, a caller that
launches one `evolve*` run per loop (for example GRQ's `worker/sampler.sh`)
should enforce its own hard kill on each loop. It also covers two cases the
in-process watchdog does not. One is a Worker that cannot load: the run then
logs `[Neat] event-loop watchdog unavailable: …` and only the in-process bound
applies. The other is a run with no `timeoutMinutes`, for which nothing is
armed. For a loop launched with `timeoutMinutes` = T, kill it at:

```text
start + T + min(15, max(1, T)) + min(60, 4×T) + margin   (minutes)
```

| Term                 | Source                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `T`                  | The soft timeout, `timeoutMinutes`                                                                                                               |
| `min(15, max(1, T))` | The grace clamp in `computeHardDeadlineTS` (`HARD_DEADLINE_GRACE_MINUTES`); `start + T + grace` is the hard cap                                  |
| `min(60, 4×T)`       | Generation 1's extra allowance in `computeFirstGenerationDeadlineTS` (`FIRST_GENERATION_MAX_EXTRA_MINUTES`, `FIRST_GENERATION_TIMEOUT_MULTIPLE`) |
| `margin`             | At least `DEFAULT_WATCHDOG_MARGIN_MS`, 5 minutes, the margin the in-process watchdog adds                                                        |

These constants and helpers all live in
[`src/NEAT/HardDeadline.ts`](../src/NEAT/HardDeadline.ts). Worked example, T = 6
with a 5-minute margin: the hard cap is 6 + 6 = 12 minutes, the first-generation
bound is 12 + min(60, 24) = 36 minutes, and the per-loop kill lands at 36 + 5 =
**41 minutes** after `start`. Once generation 1 completes, the in-process
watchdog re-arms at max(hard cap, the moment generation 1 completes) + margin.
For T = 6 that is 17 minutes only when generation 1 finishes within 12 minutes;
otherwise it is 5 minutes after generation 1 completes (generation 1 finishing
at minute 20 re-arms to minute 25, and its breach line reads
`Run wedged after 1500s`). The 41-minute kill still bounds every loop in which
generation 1 completes by minute 36, its own bound. The in-process watchdog
measures from the start `evolve*` itself records, which comes after the process
launches. A caller that measures `start` from the launch should therefore round
the margin up to cover start-up. That way the in-process watchdog fires first
and its breach line is printed. That holds for a generation 1 that completes
within its bound. A generation 1 that completes later (a blocked loop that
unblocks between minute 36 and minute 41) re-arms the watchdog as late as minute
46, after the caller's 41-minute kill, so the caller's kill fires first and no
breach line is printed.

## 🐕 The event-loop watchdog primitive (Issue #4066)

The in-process bounds above all run on the run's own event loop:
`awaitWithinHardDeadline` polls with `setInterval`, and the others are checks
the loop reaches between steps. A main thread blocked in a synchronous loop, or
a V8 heap thrashing in garbage collection, silences them exactly when they are
needed (#4060). `armEventLoopWatchdog` in
[`src/NEAT/EventLoopWatchdog.ts`](../src/NEAT/EventLoopWatchdog.ts) runs the
deadline in a Worker instead. At breach it writes the breach line to stderr and
sends `SIGKILL` to the process, which exits with status 137. The line ends with
three heartbeat fields that say how long the main thread had been silent (see
[Main-thread heartbeat and reading a breach line](#main-thread-heartbeat-and-reading-a-breach-line-issue-4096)).
`SIGKILL` is used because `SIGTERM` is swallowed by the listeners the training
entry points register, and `Deno.exit` from a Worker ends only that Worker. A
`{generation}` token in the breach line is replaced with the last generation the
run recorded. If the Worker cannot load, the primitive logs
`[Neat] event-loop watchdog unavailable: ...` and only the in-process bound
applies.

### Armed by the training entry points (Issue #4067)

When `timeoutMinutes` is set, `evolveDir` and `evolveRL` arm the watchdog
through `armRunWatchdog` in
[`src/creature/EvolveRunWatchdog.ts`](../src/creature/EvolveRunWatchdog.ts), at
the start of the main try block and before the population is seeded. With no
`timeoutMinutes` nothing is armed.

- **Generation 1.** The deadline is
  `Date.now() + max(0, firstGenerationDeadlineMS - now()) + margin`, where
  `now()` is the run's clock. An injected start in the past therefore cannot
  schedule a kill before the margin. The helper is
  `computeWatchdogDeadlineEpochMS` and the default margin is
  `DEFAULT_WATCHDOG_MARGIN_MS` (5 minutes, which covers the bounded teardown);
  both live in [`src/NEAT/HardDeadline.ts`](../src/NEAT/HardDeadline.ts).
- **After generation 1 completes** the watchdog is re-armed using the same
  formula with `hardDeadlineMS`. Because `max(0, hardDeadlineMS - now())` is
  zero once the hard cap has passed, the deadline is max(hard cap, the moment
  generation 1 completes) + margin: the hard cap + margin when generation 1
  finishes before the cap, otherwise the margin after generation 1 completes.
  The generation counter is updated after every completed generation.
- **Disarm.** A `finally` disarms the watchdog, so a normal return, a thrown
  error and the SIGTERM path all release it.
- **Breach.** At the scheduled deadline the watchdog writes one stderr line,
  then SIGKILLs the process, which exits with status 137. `<s>` is the run's
  elapsed seconds at the breach. The six trailing fields
  (`lastHeartbeatAgeMs=<ms> inFlightPhase=<phase> heartbeatIntervalMS=<ms> lastHeartbeatHeapUsedMB=<MiB> heapLimitMB=<MiB> activeOperation=<detail|untracked>`)
  are appended to the end of the line; the text before them is unchanged.
  `activeOperation` is always last, is bounded to 255 characters and may contain
  spaces, so read everything after `activeOperation=` as one value:
  - during generation 1:
    `[Neat] First generation wedged after <s>s (event loop blocked past the first-generation bound; watchdog killing the process) — first-generation-wedged lastHeartbeatAgeMs=<ms> inFlightPhase=<phase> heartbeatIntervalMS=<ms> lastHeartbeatHeapUsedMB=<MiB> heapLimitMB=<MiB> activeOperation=<detail|untracked>`
  - later:
    `[Neat] Run wedged after <s>s at generation <n> (event loop blocked past the hard cap; watchdog killing the process) lastHeartbeatAgeMs=<ms> inFlightPhase=<phase> heartbeatIntervalMS=<ms> lastHeartbeatHeapUsedMB=<MiB> heapLimitMB=<MiB> activeOperation=<detail|untracked>`,
    where `<n>` is the number of generations completed.

```mermaid
stateDiagram-v2
    [*] --> Gen1Armed: timeoutMinutes set, arm at generation 1 deadline + margin
    Gen1Armed --> HardCapArmed: generation 1 completes, re-arm at max(hard cap, completion) + margin
    Gen1Armed --> Disarmed: return, throw or SIGTERM (finally)
    HardCapArmed --> Disarmed: return, throw or SIGTERM (finally)
    Gen1Armed --> Killed: loop blocked, deadline passes, SIGKILL (137)
    HardCapArmed --> Killed: loop blocked, deadline passes, SIGKILL (137)
    Disarmed --> [*]
    Killed --> [*]
```

A blocked main thread cannot return
`terminationReason: "first-generation-wedged"`, so on this path the caller sees
exit 137 and the stderr line only. When the loop does yield, the in-process
bound fires first, because the watchdog deadline is that bound plus the margin,
and it returns `terminationReason` exactly as before. SIGKILL skips in-process
cleanup (checkpoint flush and SIGTERM teardown). That is accepted for a
last-resort bound.

### Main-thread heartbeat and reading a breach line (Issue #4096)

A breach line says that a deadline passed. On its own it does not say whether
the main thread was blocked or only over budget. The heartbeat is the
measurement that tells the two apart.

- **Written by the main thread.** The main thread writes the epoch-ms of its
  latest timer tick into a `SharedArrayBuffer` every `heartbeatIntervalMS`, and
  once at arm. It writes the V8 heap used (`Deno.memoryUsage().heapUsed`)
  alongside each tick, and the isolate's heap limit once at arm, into a separate
  `SharedArrayBuffer`. The default is `DEFAULT_HEARTBEAT_INTERVAL_MS` (1000 ms),
  set with the `heartbeatIntervalMS` option on `armEventLoopWatchdog`. The timer
  is unreferenced, so it never keeps the process alive, and `disarm()` clears
  it.
- **Read at breach.** The Worker reads the buffer when the deadline passes.
  `lastHeartbeatAgeMs` is the time since the main thread's latest tick.
- **Non-fatal stall line.** The main thread also checks each tick. When a tick
  is late by `stallReportMS` or more (default `DEFAULT_STALL_REPORT_MS`, 10 s;
  an option on `armEventLoopWatchdog`), it logs one `warn` line and does not
  kill the process:
  `[Neat] main loop stalled for <ms>ms (heartbeat every <n>ms) at generation <n|unknown>; phase at last heartbeat: <phase>, phase now: <phase>; longestOperationMs=<ms> longestOperation=<detail|untracked>; activeOperation=<detail|untracked>`.
  `activeOperation` is the latest operation published with `setPhase`, the same
  field the breach line carries. `longestOperation` is the operation that ran
  longest since the previous heartbeat, because several operations can be
  published in one synchronous run and the latest is not necessarily the one
  that blocked (Issue #4281). It shows a block that stayed under the deadline.
  The check uses the wall clock, so a clock step can produce a false line.
- **`inFlightPhase`** is the phase the main thread most recently entered: one of
  `untracked` (outside any tracked phase, for example checkpoint or bookkeeping
  between generations), `fitness`, `sort`, `write-scores`, `fine-tune`,
  `parent-selection`, `result-processing`, `breeding`, `mutation`, `pre-warm` or
  `deduplication`. `fine-tune` covers the fine-tune population
  (`FindTunePopulation.make`, which calls `fineTuneImprovementCooperatively`)
  that runs between write-scores and parent selection, yielding before each
  sub-step (Issue #4316). `parent-selection` covers ranking, breeding-quota
  allocation and, with a worker pool, each worker's first pair (selection,
  father copy and request export). That first pair is dispatched without waiting
  for a timer turn so the workers breed while result processing runs, as before.
  Every later pair yields to the event loop first and is selected under
  `breeding`, with `activeOperation` naming the step (`parent-selection`, then
  the father copy and request export). The main-thread fallback with no worker
  pool is the one behaviour change: every pair, the first included, is selected
  under `breeding`. `result-processing` covers merging the completed training
  and discovery results (`processCompletedResults`) while the workers breed.
  `breeding` covers the wait for worker breeding: in it the main thread
  configures the mutator, selects every later pair and builds its father copy
  (`selectParent`, `findFather`, `createCompatibleFatherFromCreatures`,
  `Creature.fromJSON`), and handles each offspring a worker returns
  (`Creature.fromJSON`, memetic `discover`, and exporting the next pair). A
  stall under `breeding` can therefore be pair selection or father
  materialisation for a large creature, not only offspring handling. While it
  waits for the breeding results the main thread publishes
  `activeOperation=operation=await-breeding …`, and each worker queue publishes
  `await-breeding-reply` after it dispatches a pair and when it runs out of
  pairs. A stall under either label means the main thread was waiting for
  breeding, or, after the last queue ran out of pairs, doing the short
  bookkeeping before `mutation`, so the block was not a breeding step on the
  main thread but other event-loop work: receiving a worker message (a breeding
  reply included, before its `offspring-load`), another task's handler, or
  garbage collection (Issue #4281). An `await-breeding` stall that follows a
  `[DiscoveryReplayRunner] Worker init failed` line was, on releases before the
  replay-worker retry (Issue #4281), discovery replay scoring running directly
  on the main thread; in a pool of two or more, replay workers are now retried
  on a fresh worker thread rather than run there. `NeatEvolution` sets the phase
  per generation through `neat.markPhase`, and `RunWatchdog.setPhase` forwards
  it. A marker is cleared back to `untracked` when its work returns, so spans
  between tracked phases (speciation, population assembly) read `untracked`.
  Dedup and write-scores can overlap other work in time, so the field names the
  most recently entered phase, not necessarily the one that is stuck. The list
  is `EVENT_LOOP_WATCHDOG_PHASES` in
  [`src/NEAT/EventLoopWatchdog.ts`](../src/NEAT/EventLoopWatchdog.ts).
- **`heartbeatIntervalMS`** is the interval in force, so the age can be read
  against it.
- **`lastHeartbeatHeapUsedMB`** is the V8 heap used (MiB) the main thread
  recorded at its last heartbeat tick. **`heapLimitMB`** is the isolate's V8
  heap limit (MiB, `heap_size_limit` from `node:v8`), read once at arm. Either
  reads `unknown` when it was not measured.
- **`activeOperation`** is the latest operation detail the run published, such
  as `operation=mutation-operator:SUB_NODE generation=3 neurons=… synapses=…`,
  or `untracked` when the run was between phases (including after a generation
  was cooperatively abandoned). It is the last field, at most 255 characters,
  and may contain spaces.

Read `lastHeartbeatAgeMs` against `heartbeatIntervalMS`:

| Age against the interval   | What it means                                                                                                                          |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| About one interval or less | The main event loop was alive and servicing timers. The run was over budget: slow, not wedged.                                         |
| Far above the interval     | The main event loop was not servicing timers for about `lastHeartbeatAgeMs`. It was blocked for roughly that long, in `inFlightPhase`. |

A reading between these two is not classified; treat it as inconclusive. Both
readings are measurements of timer behaviour. The parenthetical in the breach
line, such as `(event loop blocked past the hard cap; …)`, describes the
condition the deadline was set to catch. It is fixed wording, not a measurement,
so decide from the trailing fields.

When the age says blocked, read the heap fields. A last reading close to
`heapLimitMB` points at garbage collection near the heap limit (V8 runs
back-to-back full collections on the main thread). A reading with plenty of
headroom points at synchronous main-thread work in `inFlightPhase`. This is an
inference aid, not a measurement of GC time.

An illustrative breach example, with the values made concrete:

```text
[Neat] Run wedged after 1834s at generation 4 (event loop blocked past the hard cap; watchdog killing the process) lastHeartbeatAgeMs=312044 inFlightPhase=fitness heartbeatIntervalMS=1000 lastHeartbeatHeapUsedMB=2071 heapLimitMB=2163 activeOperation=untracked
```

Read this as: the main thread had not ticked for about 312 s, and it was last in
`fitness`. The heap was within about 5% of its limit at the last tick, so
garbage collection near the limit is the first suspect. The kill happens
whatever the age; the field changes the diagnosis, not the action.

Callers that treat exit 137 plus the breach line as a wedge should read
`lastHeartbeatAgeMs` first. A large age supports the wedge reading and points at
`inFlightPhase`. An age near `heartbeatIntervalMS` means the process was alive
and was killed for overrunning its budget, so it is a slow run, not a wedge.

#### Field observation (2026-11-06)

The downstream production log archive snapshot from 2026-11-06 contains no
`lastHeartbeatAgeMs`, `main loop stalled` or `Run wedged` line, and no green
final loop on a swap-backed 8 GB host. Its five tracked log files do not provide
the closing evidence requested by Issue #4096. The only `neat-ai` release marker
in that snapshot is 7.1.3 in the scorer log; it is not a learning run with the
heartbeat diagnostics.

One useful older learning-run log in the archive records GRQ 1.1.213, NEAT-AI
7.1.2, generation 2 on rocket@GRQ-3 (10 CPUs, 16 GB RAM, about 8 GB available,
load averages `49.79 58.48 50.43`):

```text
[Timing] fitness=34710ms breeding=133950ms breedingWorker=133949ms mainThreadOverlap=0ms resultProcessing=0ms memoryEviction=3ms preWarm=508ms pipelineOverlap=526ms sort=0ms writeScores=194ms mutation=0ms deduplication=974ms speciation=18ms total=232627ms
[DiscoveryReplayRunner] Worker init failed; falling back to direct execution for this worker slot. Error: [WasmWorkerInit] Worker init: no response after 60s (worker=worker-25). Parent-observed: handshakeMs=60000 parentStallMs=5942 loopBlockedMs=64941 spawnToInitMs=0 workerError=none heartbeat=none wasm[cache=hit cacheDir=/Users/rocket/.cache/neat-ai/wasm bundleBytes=1039068 bundleLoadMs=24 glueImportMs=30 instantiateMs=6 wasmTotalMs=61].
```

This run shows a 64,941 ms parent loop block while the reported mutation phase
was 0 ms; it excludes mutation as the cause of this instance only. The host load
was high, but the log has no RSS, page-fault, swap-activity or GC-trace
measurements. It predates non-fatal stall reporting and contains no watchdog
heartbeat-age reading: the heartbeat already existed, but its age was reported
only on a fatal breach. It cannot distinguish CPU starvation from paging or
identify the generation-11 cause. This is field evidence, not the illustrative
breach example above.

#### Field observation (2026-11-13)

Source: the downstream production log archive, two learning-run logs that the
archive's triage later removed: `GRQ-19-sloth.log` (commit `a34f9c1`,
2026-11-09, neat-ai 7.1.14) and `GRQ-21-sloth.log` (commit `d78afa4`,
2026-11-12, neat-ai 7.1.17). Both hosts have 10 CPUs and 16 GB RAM, with about
13-14 GB available and no swap-backed heap grant.

Both sampler loop 1 runs died of a V8 heap-limit abort (`Learn.ts exited 133`)
at a 4326 MB heap. The OOM retry relaunched loop 2 at half the heap (2163 MB),
with `heavyWorkers 1, threads 1` and popSize 5, and generation 1 of loop 2
wedged on both hosts (first GRQ-19, second GRQ-21):

```text
[Neat] First generation wedged after 2100s (event loop blocked past the first-generation bound; watchdog killing the process) — first-generation-wedged lastHeartbeatAgeMs=1999298 inFlightPhase=breeding heartbeatIntervalMS=1000
[Neat] First generation wedged after 2100s (event loop blocked past the first-generation bound; watchdog killing the process) — first-generation-wedged lastHeartbeatAgeMs=1982754 inFlightPhase=breeding heartbeatIntervalMS=1000
```

What is measured: the main loop was blocked for about 1,983-1,999 s of the 2,100
s bound, so these were wedges, not slow runs. Neither host had a swap-backed
heap grant, so paging on one is not needed to explain them. `setPhase` writes
shared memory synchronously, so at the kill the main thread was in the breeding
window: past fitness, and short of the `mutation` marker.

Recurring non-fatal stalls in the same runs line up with the main-thread
`mutation` timing of the same generation. The stall line names the phase at the
last tick and at the next one, so a synchronous mutation reads `breeding` ->
`deduplication`.

| Host   | Generation | `main loop stalled for` | `mutation=` |
| ------ | ---------- | ----------------------- | ----------- |
| GRQ-19 | 1          | 17500 ms                | 16197 ms    |
| GRQ-19 | 2          | 77491 ms                | 74993 ms    |
| GRQ-21 | 1          | 17829 ms                | 16774 ms    |
| GRQ-21 | 2          | 106255 ms               | 103899 ms   |
| GRQ-21 | 4          | 15570 ms                | 13683 ms    |

The table's `Generation` column is the evolve generation number (the
`Generation N score …` line). The stall line's `at generation <n>` counts
completed generations, so it reads one less than the column; the quoted pair
below is the GRQ-21 generation 2 row.

One source pair, verbatim:

```text
[Neat] main loop stalled for 106255ms (heartbeat every 1000ms) at generation 1; phase at last heartbeat: breeding, phase now: deduplication
[Timing] fitness=19041ms breeding=31382ms breedingWorker=31382ms mainThreadOverlap=2ms resultProcessing=0ms preWarm=610ms pipelineOverlap=614ms sort=0ms writeScores=10ms mutation=103899ms deduplication=1416ms speciation=4ms total=172667ms
```

The stalls that span `breeding` -> `deduplication` match the same generation's
`mutation=` time to within about 1-2.5 s, so they are the synchronous
`mutator.mutate` on the main thread.

A second set of stalls spans the end of fitness to breeding, where the phase at
the last heartbeat is `fitness` or `write-scores` and the phase now is
`breeding`: GRQ-19 20274 ms (generation 1) and 36352 ms (generation 2); GRQ-21
30398 ms, 25526 ms, 14982 ms, 15121 ms and 40536 ms (generations 1-5).

`[Timing]` itemises part of that window: `sort=`, `writeScores=` (which includes
`speciation=`), and, inside `breeding=`, `resultProcessing=` and
`mainThreadOverlap=`. It does not itemise four parts: the tail of fitness after
the last heartbeat (only bounded by `fitness=`); the post-fitness bookkeeping
between fitness returning and sort (the squash-effectiveness commit), which
`fitness=` does not bound; the unmarked main-thread span between write-scores
and parent selection (species statistics, elitists, `simplify`, discovery,
replay and training scheduling, CRISPR, the creative-thinking clone and
fine-tune population); and, inside `breeding=`, parent selection and the
synchronous start of `breedBatch`. From the change that adds the `fine-tune`
phase, `[Timing]` itemises the fine-tune population as `fineTune=` and the
watchdog names it `fine-tune`; the four-part list above describes the logs
quoted here, not the current code.

For each stall, the itemised steps it could overlap give an upper bound on how
much of it they explain, and in two generations the stall is longer than that
bound:

| Host   | Generation | Last phase     | Stall    | Itemised bound                                                           | Not itemised |
| ------ | ---------- | -------------- | -------- | ------------------------------------------------------------------------ | ------------ |
| GRQ-21 | 1          | `fitness`      | 30398 ms | 15776 + 0 + 20 + 6882 = 22678 ms (fitness, sort, write-scores, breeding) | ≥ 7720 ms    |
| GRQ-21 | 4          | `write-scores` | 15121 ms | 39 + 9467 = 9506 ms (write-scores and breeding)                          | ≥ 5615 ms    |

So at least 7.7 s of the GRQ-21 generation 1 block was in the post-fitness
bookkeeping or the span between write-scores and parent selection. The
generation 4 stall started at a tick in write-scores, after the bookkeeping and
sort, so at least 5.6 s of that block was in the span between write-scores and
parent selection. In four of the other five stalls, the itemised steps the stall
could overlap add up to at least the stall (for GRQ-19 generation 1 only their
sum does: 14773 + 34 + 5771 = 20578 ms against 20274 ms), so these logs do not
place them. The GRQ-21 generation 5 stall has no `[Timing]` line, because loop 1
aborted first. `sort=` (0 ms), `writeScores=` (10-39 ms), `speciation=` (4-13
ms) and `resultProcessing=` (0-1 ms) are each too small to explain any of the
stalls.

For the two fatal wedges, `inFlightPhase=breeding` shows where the main thread
was when it was killed, not where the block began. A synchronous run can cross
several phase marks without yielding, as the stalls above do. In 7.1.14 and
7.1.17, the `breeding` marker came after the span between write-scores and
parent selection, and `mutation` came after the breeding await.

- **GRQ-21 (7.1.17):** the synchronous run still in progress at the kill began
  after the main thread reached `await breedingPromise`. The last line before
  the breach is
  `[training-backend] task=7600c3d3 backend=wasm deadlineSent=no capability=none`.
  The parent writes that line in its worker `message` listener (Issue #4146),
  which runs only when the event loop turns, after `Training 7600c3d3 scheduled`
  in the span before parent selection. Between write-scores and mutation, the
  only point where `evolve()` yields is `await breedingPromise`. So the loop
  turned there, and the run that was still blocking at the kill started later,
  in a callback during the breeding await. The heartbeat timer may not have
  fired in that turn: a handler can run before it and block first. So the 1,983
  s age can also include time before the await. This placement assumes worker
  breeding. Without breeding workers, `breedBatch` falls back to `breedSingle`
  on microtasks and the loop never turns there. The logs do not show which path
  loop 2 took, because loop 2 printed no `[Timing]` line. On the worker path,
  the most likely callback is the per-offspring handling in `breedBatch`
  (`Creature.fromJSON`, memetic `discover`, the next pair's breed request). Any
  other main-thread callback in that window, such as a worker message handler or
  a timer, is not ruled out.
- **GRQ-19 (7.1.14):** that release does not relay the worker line. The last
  line is `Training 3af78fb3 scheduled`, so the block was still in progress in
  the breeding window when the process was killed. Part of it may have started
  earlier, in the span before parent selection.

Measured heap pressure in loop 1: the V8 abort that ended loop 1 on each host
printed its last GCs, with the heap at 4,214-4,257 MB of the 4,326 MB grant and
average mutator utilisation 0.272 (GRQ-19) and 0.350 (GRQ-21). So at the end of
loop 1, just before the halved-heap loop 2, the process was spending about 65-73
% of its time in garbage collection:

<!-- cspell:ignore walltime -->

```text
[52824:0x955880000]   325418 ms: Incremental Mark-Compact (reduce) 4257.0 (4294.3) -> 4247.7 (4261.2) MB, pooled: 0.0 MB, 1006.09 / 0.00 ms (+ 189.1 ms in 41 steps since start of marking, biggest step 13.1 ms, walltime since start of marking 1237 ms) (average mu = 0.272, …
[9579:0x91f87c000]   514785 ms: Incremental Mark-Compact (reduce) 4231.9 (4351.5) -> 4214.4 (4285.7) MB, pooled: 0.0 MB, 35.76 / 0.00 ms (+ 943.1 ms in 176 steps since start of marking, biggest step 29.1 ms, walltime since start of marking 1077 ms) (average mu = 0.350, …
```

Inferred, not measured: both fatal wedges followed that OOM at twice the heap,
so the leading suspect for the 2,000 s block is garbage collection near the 2163
MB limit inside the breeding window. The loop-2 logs carry no GC trace and
predate the heap fields and the split of the breeding window, so they cannot
confirm it. A breach line from a release carrying
`lastHeartbeatHeapUsedMB`/`heapLimitMB` and the
`parent-selection`/`result-processing` phases will. The 2026-11-21 breach below
carries those fields; see it for what they showed.

The generation-11 case in Issue #4096 (7.0.62, 8 GB swap-backed host) was not
reproduced; these logs are from different hosts and generation 1. The next
subsection finds a cause for blocks in `mutation`; the generation-11 block ended
inside fitness, so it is not that cause.

#### Field observation (2026-11-21) and root cause

Source: the downstream production log archive (commit `93d01786`, removed by
that triage). Host grq@Mac-Ultra-M2 (24 CPUs, 64 GB RAM, 60.9 GB available at
start), `option=learn` (`evolveDir`, popSize 40, 26 training workers), neat-ai
7.1.31, failed 2026-11-20 20:31:55 AEDT. Creatures were about 10.3k neurons and
66k synapses.

```text
[Neat] main loop stalled for 150673ms (heartbeat every 1000ms) at generation 0; phase at last heartbeat: untracked, phase now: untracked
[Neat] main loop stalled for 67294ms (heartbeat every 1000ms) at generation 0; phase at last heartbeat: write-scores, phase now: breeding
[Neat] main loop stalled for 51121ms (heartbeat every 1000ms) at generation 0; phase at last heartbeat: breeding, phase now: deduplication
Generation 1 score 0.4276416426684555 (avg: -0.1896) error 0.5706408773565167 time 27m 19s 374ms
[Neat] main loop stalled for 67263ms (heartbeat every 1000ms) at generation 1; phase at last heartbeat: fitness, phase now: fitness
[Neat] main loop stalled for 100507ms (heartbeat every 1000ms) at generation 1; phase at last heartbeat: write-scores, phase now: breeding
[Neat] Run wedged after 3900s at generation 1 (event loop blocked past the hard cap; watchdog killing the process) lastHeartbeatAgeMs=380135 inFlightPhase=mutation heartbeatIntervalMS=1000 lastHeartbeatHeapUsedMB=16257 heapLimitMB=20396
```

Measured from the last line: a 380 s main-thread block in `mutation`, with the
heap at 80 % of its limit (16,257 of 20,396 MB), on a host with no swap
pressure. Paging is not needed to explain it.

**Root cause: `prune_synapse` in NEAT-AI-core is quadratic in creature size.**

The measurements below come from one idle aarch64 Linux host running Deno 2.9.8.
They are indicative timings from a shared host, not a gate.

- `Mutator.mutate` on 40 clones of a seeded production-scale creature (10,257
  neurons including 2,054 inputs, 64,940 synapses, built with `buildNetwork`
  from `bench/_productionScaleCreature.ts` and repaired once with
  `fix({ forwardOnly: true })`), mutationRate 1, took 92,074 ms in total. One
  `SUB_CONN` took 85,292 ms; the clones were each that creature's first prune,
  so that figure includes splicing it (see below). The other 39 mutations took
  about 7 s together (`MOD_BIAS` 22 × 25.7 ms mean, `MOD_WEIGHT` 16 × 27.0 ms,
  `SUB_NODE` 65 ms; `repairAfterMutation` 110 ms mean per creature).
- `SubConnection` (`src/mutate/SubConnection.ts`) hands the creature to
  `corePruneSynapse` (`src/wasm/WasmPruneSynapse.ts`). Timing that call
  directly: export 8–11 ms, `loadFrom` 35–64 ms, and the core call itself:

  | Neurons | Synapses | First call (also splices the creature's spliceable `IDENTITY` neurons) | Settled creature |
  | ------: | -------: | ---------------------------------------------------------------------- | ---------------: |
  |   4,107 |   26,930 | 11,246 ms (direct) / 11,641 ms (operator)                              |         2,275 ms |
  |   6,157 |   39,486 | 25,801 ms (direct)                                                     |    6.1 s (bench) |
  |  10,257 |   64,940 | 84,077–86,192 ms                                                       |        15,922 ms |

  The settled-row sizes are those after the first call: 4,032 / 27,137 and 9,818
  / 66,052 (the 6,157-neuron row is the bench's). On a settled creature, 2.4×
  the neurons costs 7× (2,275 → 15,922 ms). The settled figure is the one that
  matters at the field size: about 16 s per `SUB_CONN` at 9,818 neurons / 66,052
  synapses, every call, with a first call on new `IDENTITY` structure costing
  several times more.
- Inside core (a native release build of NEAT-AI-core `1d44889`, the revision
  `deno.json` pins), `prune_synapse` runs `cleanup_creature_with` with
  `splice_identity: true`. On a creature that cleanup has already settled (one
  pass, nothing changes), the pass took 1.41 s at 1,978 non-input neurons /
  27,137 synapses and 18.27 s at 7,764 / 66,056. The `splice_identity_neurons`
  step was 1.386 s of the 1.41 s (canonicalise 10.7 ms, every other step under 1
  ms). For every hidden `IDENTITY` neuron (930 in the larger creature)
  `plan_splice` rebuilds the squash map and clones the whole synapse list, then
  scans it linearly once per rewired edge, and most of those plans are then
  refused by the net-new-synapse cap (`MAX_NET_NEW_SYNAPSES_PER_SPLICE`). Each
  pass therefore costs O(identity neurons × synapses).
- Which releases: 7.0.62 and 7.1.31 (read from their published `deno.json` on
  JSR) and the current `deno.json` all pin core
  `1d44889e405e4e0cfb553321b44cc39e7d771f5f`, which has
  `splice_identity_neurons` (added in core PR #703, 2026-09-16). `SubConnection`
  has called `corePruneSynapse` since NEAT-AI PR #3988 (Issue #3976,
  2026-09-09), so 7.0.62 shipped the same path.

**What this answers, and what it does not**

- Measured: the quadratic step is main-thread work in `mutation`, synchronous
  WASM with no yield, and it costs about 16 s per `SUB_CONN` on a settled
  creature, and up to 86 s when the call also splices new `IDENTITY` neurons, on
  an idle core at the field creature size without any paging. `mutate` runs
  these calls back to back on the main thread for the whole generation, so about
  two dozen settled calls, or four or five first calls, add up to the 380 s
  block, fewer on a loaded host. Paging is therefore not needed to explain a
  multi-minute block. The 2026-11-21 breach (no swap, `inFlightPhase=mutation`)
  measured a block of that size in that phase; it does not record which operator
  was running, so attributing it to `SUB_CONN` is inferred.
- Not the same step, as far as the 7.0.62 log shows. Its abandon line reads
  `[Neat] Hard deadline (timeoutMinutes + grace) exceeded — stalled in fitness; interrupting and abandoning 1 in-flight task(s) (0 discovery, 1 training): 6c800994`.
  At head, that line comes from `Neat.abandonInFlightPastHardDeadline`
  (`src/NEAT/Neat.ts`), which prints `stalled in <phase>` only when
  `inFlightPhase` is set. The only caller of `enterInFlightPhase` is the fitness
  window in `src/NEAT/NeatEvolution.ts` (set at line 328, cleared by
  `leaveInFlightPhase` at line 343), and the interval poll
  (`pollHardDeadlineWatchdog`, line 332) runs only while `evolve()` awaits
  `neat.fitness.calculate`. The published 7.0.62 `src/NEAT/NeatEvolution.ts` (on
  JSR) has the same structure: the phase is set at line 323, polled at line 327
  and cleared at line 338. So when the loop next turned, generation 11 was still
  inside the fitness window, after generation 10's mutation had finished. So the
  generation-11 block was not `SUB_CONN` in mutation. What it was is in
  [the generation-11 signature](#the-generation-11-signature-a-whole-process-suspension)
  below: a suspension of the whole process, not main-thread work.
- The 2026-11-13 wedges (`inFlightPhase=breeding`) are not explained by this
  step; they remain as recorded above.

**Remedy**

The fix belongs in NEAT-AI-core: refuse a splice the cap will refuse before
cloning the synapse list, and build the squash map once per sweep. A fix is on
the NEAT-AI-core branch `fix/splice-identity-quadratic-neat-ai-4096`; NEAT-AI
picks it up through the ordinary core bump once a core release carries it. Until
then every release pinning `1d44889` pays this cost on every `SUB_CONN`.

To reproduce: `deno bench -A bench/PruneSynapseProductionScale.ts`.

#### Field observation (2026-11-29)

Source: the downstream production log archive at commit `427ea8a` (2026-11-29),
`GRQ-25-rocket.log`, rocket@GRQ-25, neat-ai 7.1.41. Host: 24 GB RAM,
`[heap-grant] stage=SamplerLearn | Heap: 6988 MB | Total RAM: 24 GB`, memory
profile `profile=low-memory popSize=9`. Creatures up to 10,572 neurons / 67,929
synapses. Sampler loop 1 (`Sample rate: 0.01, timeout: 7`). Every generation was
scored by the batch Rust scorer
(`[NEAT-AI] Batch scorer partition: 6 forwardOnly batched, 0 recurrent batched, 0 per-creature`).
No swap-backed heap grant.

**Measured.** For each of its 22 `[Timing]` lines, the time no phase accounts
for is `total` − (`fitness` + `breeding` + `sort` + `writeScores` + `mutation` +
`deduplication` + `memoryEviction`). `resultProcessing`, `speciation` and
`preWarm` run inside `breeding`, `writeScores` and `deduplication` respectively
(the pipeline-overlap comment in `src/NEAT/NeatEvolution.ts`), so they are not
subtracted again. For logs from this change on, subtract `fineTune` as well,
since it is now itemised; the 7.1.41 lines have no `fineTune=` field. That
unitemised time was 4,162–13,294 ms in every generation, whether or not a stall
was reported. One pair, verbatim:

```text
[Neat] main loop stalled for 15080ms (heartbeat every 1000ms) at generation 9; phase at last heartbeat: fitness, phase now: deduplication
[Timing] fitness=5441ms breeding=0ms breedingWorker=0ms mainThreadOverlap=0ms resultProcessing=0ms preWarm=111ms pipelineOverlap=114ms sort=0ms writeScores=10ms mutation=4282ms deduplication=4403ms speciation=3ms total=24343ms
```

In that generation the unitemised time is 10,207 ms. The stall covers it, plus
`mutation=` and part of `deduplication=`.

Stalls whose last phase was `fitness`, with that generation's `[Timing]` values
(all in ms; the stall line is printed during the same generation, before its
`[Timing]` line):

| Stall | Fitness | Mutation | Deduplication | Unitemised |
| ----: | ------: | -------: | ------------: | ---------: |
| 15080 |    5441 |     4282 |          4403 |      10207 |
| 14234 |   14621 |        0 |          3642 |      13101 |
| 15763 |    7399 |     5837 |           417 |       9433 |
| 19190 |    9221 |     5678 |          3870 |      12089 |
| 14037 |   10224 |        0 |          3120 |      13294 |
| 11744 |   53111 |     5019 |           288 |      10795 |

**What it shows.** A block that starts while the phase reads `fitness` and is
only noticed in `breeding` or `deduplication` runs on through main-thread work
that no `[Timing]` phase covers. The batch scorer awaits a subprocess
(`Deno.Command.output()` in `src/score/RustScorerBridgeInternal.ts`), and timers
keep firing during that await (checked on this host: a 2 s child, maximum timer
gap 108 ms). So paging is not needed to explain a multi-second block that starts
at the end of fitness. Such blocks occur on this 24 GB host, which has no
swap-backed heap grant.

**Candidate for the unitemised time (inferred, not measured in the field).** The
fine-tune population is one candidate. At the time of these measurements
`FindTunePopulation.make` called `fineTuneImprovement` several times per
generation, synchronously on the main thread, and no phase marked it before the
watchdog `fine-tune` phase and the `fineTune=` field. Indicative figures from
one idle aarch64 Linux host running Deno 2.9.8 (a shared host, not a gate;
`deno bench -A bench/FineTuneImprovementProductionScale.ts`):

- `deno run --cpu-prof` of `evolveDir` on the 5,300-neuron creature
  (populationSize 6, 7 generations, a 64-record dataset, no Rust scorer,
  discovery or training backend): `evolve` had 10,893 ms of main-thread CPU
  inclusive, of which `FindTunePopulation.make` was 8,570 ms and
  `fineTuneImprovement` 7,997 ms.
- Bench, one `fineTuneImprovement` call per row (5,300 neurons / 87,876
  synapses; 10,588 neurons / 175,937 synapses):

  | Neurons | Synapses | popSize 1 | popSize 4 |
  | ------: | -------: | --------: | --------: |
  |   5,300 |   87,876 |    462 ms |  1,404 ms |
  |  10,588 |  175,937 |  1,039 ms |  3,680 ms |

  A second run on the same host measured 537 ms / 1.7 s / 1.3 s / 5.5 s for the
  same four cases (indicative, shared host).

From Issue #4231, fine-tune yields to the event loop, and from Issue #4316 it
does so before each sub-step rather than only between candidates, so this block
is no longer one synchronous stretch. Each sub-step remains synchronous, except
that the compaction's core call runs in a pool worker when one can take it (see
[cooperative generation construction](#cooperative-generation-construction)).

The 7.1.41 log cannot say how much of each generation's unitemised time is the
fine-tune population and how much is the other untracked work (discovery and
training scheduling, CRISPR, creative thinking, population assembly). That is
inferred, not measured. From this change, `fineTune=` in `[Timing]` and the
`fine-tune` watchdog phase measure it in the next field run.

**What it does not answer.** The generation-11 block in Issue #4096 (7.0.62, 8
GB swap-backed host) ended inside the fitness window (see
[the 2026-11-21 subsection](#field-observation-2026-11-21-and-root-cause)), so
neither the fine-tune population nor `SUB_CONN` explains it. The next subsection
places it.

#### The generation-11 signature: a whole-process suspension

The 7.0.62 log in Issue #4096 printed three lines in this order, then exited
137:

```text
[Neat] Run wedged after 3180s at generation 10 (event loop blocked past the hard cap; watchdog killing the process)
[Neat] Hard deadline (timeoutMinutes + grace) exceeded during generation 11 — abandoning the in-flight generation and keeping the 10 generation(s) already evolved
[Neat] Hard deadline (timeoutMinutes + grace) exceeded — stalled in fitness; interrupting and abandoning 1 in-flight task(s) (0 discovery, 1 training): 6c800994
```

The first line comes from the watchdog thread, which writes it and sends
`SIGKILL` straight away (`breach()` in `src/NEAT/EventLoopWatchdogWorker.ts`,
the same in 7.0.62). The second and third come from one main-thread call:
`awaitWithinHardDeadline` (`src/NEAT/HardDeadlineRace.ts`) races each
`neat.evolve()` against a 1 s `setInterval` poll, and when the cap has passed it
calls `abandonWedgedGeneration` (`src/creature/CreatureTraining.ts`), which
prints the second line and calls `Neat.abandonInFlightPastHardDeadline`, which
prints the third. 7.0.62 has the same path (`CreatureTraining.ts` lines 481–494
and 729–742 in the 7.0.62 tag). That poll and the watchdog use the same
`hardDeadlineMS`, computed from `start` at the top of `evolveDir`. So a main
thread free to run timers prints these lines at `start + T + 15` (minute 48),
five minutes before the watchdog's kill at minute 53. Here it printed them only
after the breach line, in the instant before the kill.

**Main-thread work is excluded.** A main thread still busy when the watchdog
fires cannot print anything before the kill. One free to run timers prints at
minute 48, before the breach line. The main thread printed after the breach line
only because its timers came due at the same moment as the watchdog thread's:
both threads were off the CPU and resumed together. For a synchronous block
confined to the main thread to give this order, it would have to end in the same
instant as the watchdog fired, and nothing ties the two together.

**Reproduced.** `test/creature/EvolveRunWatchdogSuspension_test.ts` arms the
real run watchdog past generation 2, enters `fitness` and runs a main-thread
poll like `awaitWithinHardDeadline`'s: the real `shouldAbandonInFlight`
predicate, on the real `HARD_DEADLINE_WATCHDOG_INTERVAL_MS`, against the same
hard cap as the watchdog. It runs in a child process:

- A synchronous main-thread loop past the hard cap is killed with the breach
  line, and the poll never prints.
- Stopping the whole child with `SIGSTOP` past both deadlines and resuming it
  with `SIGCONT` prints the breach line and the poll line together, then exits
  137. The poll line reports how late it first saw the hard cap, and the test
  asserts that lateness is at least 2 s: above the 1 s poll interval and the 1 s
  watchdog margin, so a main thread that was never suspended cannot satisfy it.
  With the suspension removed, the poll sees the cap 633 ms late and the test
  fails. On resume the two threads race. In 12 local runs (aarch64 Linux, Deno
  2.9.8) the poll line was printed in 11: after the breach line, the 7.0.62
  order, in 2 of them, and before it in 9. In the twelfth the kill landed first.
  The test does not assert the order of the two lines, because it is that race;
  the order is shown by the 12 runs, not by the test. The fixture is a model of
  the two timers, not a full `evolveDir`, and `SIGSTOP` on Linux stands in for
  whatever suspended the 7.0.62 process.

**Paging confined to the faulting thread is excluded too.** On a swap-backed
heap, paging stalls each thread when it faults. A main thread thrashing through
a 3 GB heap beside a watchdog thread that stays resident looks like a
main-thread block: the watchdog fires on time and the main thread stays silent.
That is not the 7.0.62 order. Paging fits only if it also held the watchdog
thread off the CPU until the same moment, as a host-wide stall would.

**What is left.** Something stopped every thread of the process and resumed them
together. On that host (an 8 GB MacBook Air with
`[heap-clamp] … backed by swap … this launch may page` and 2,621 MB available at
the heap grant), the candidates are a host sleep, macOS throttling the process
(App Nap or timer coalescing), or a host-wide stall under memory pressure. The
log cannot tell them apart: it carries no heartbeat age, page-fault, swap or
power line. Two limits on this reading:

- It rests on the order of the three lines. All three are written to stderr, the
  first with `writeSync` and the others through the default `Logger`
  (`console.warn`). A caller that injects its own logger or merges streams out
  of order would weaken it.
- `3180s` in the breach line is computed from the deadline
  (`src/creature/EvolveRunWatchdog.ts`), not measured, so the log does not show
  when the watchdog thread actually ran.

**What a heartbeat breach line shows for it.** With the heartbeat this issue
added, a suspension reads as `lastHeartbeatAgeMs` close to the suspension when
the watchdog thread runs first, or close to 0 when the main thread ticks first.
An age close to 0 is also what an alive but over-budget run shows. What sets a
suspension apart is the in-process `Hard deadline … exceeded` lines printed
**after** the breach line, which a busy main thread cannot print and a free one
prints minutes earlier.

## ✅ Verifying the guarantee

The end-to-end guard
[`test/creature/EvolveDirHardDeadline.ts`](../test/creature/EvolveDirHardDeadline.ts)
drives `evolveDir` with a tiny `timeoutMinutes` and stubbed never-resolving
discovery / training work, with the cap placed in the past via an injected start
timestamp (so the assertions are behavioural, never elapsed-time measurements —
the policy from Issue #2888). It asserts the run **returns**, the best creature
is loaded onto the caller's creature, `creatureStore` is written and loadable,
and the in-flight maps are empty. Its sibling
[`test/creature/EvolveDirFirstGenerationHardDeadline.ts`](../test/creature/EvolveDirFirstGenerationHardDeadline.ts)
drives the opposite case for Issue #3940 — the cap passing _during_ generation 1
but before the first-generation bound — and asserts the run still returns a
scored generation with a champion in `creatureStore`; the floor itself is
unit-covered in
[`test/NEAT/HardDeadlineFirstGeneration.ts`](../test/NEAT/HardDeadlineFirstGeneration.ts).
`test/creature/EvolveDirFirstGenerationWedged.ts` drives a generation 1 that
never settles with `timeoutMinutes` 5 and asserts `evolveDir` returns with
`first-generation-wedged` once the bound passes; the bound itself is
unit-covered in `test/NEAT/HardDeadline.ts`.
[`test/creature/EvolveRLHardDeadline_test.ts`](../test/creature/EvolveRLHardDeadline_test.ts)
drives the same cases through `evolveRL` (Issue #4056). The replay-queue
hard-cap bound has dedicated coverage in
[`test/NEAT/DiscoveryReplayQueueDeadline.ts`](../test/NEAT/DiscoveryReplayQueueDeadline.ts).

The bounded teardown has its own two layers:
[`test/creature/BoundedEvolveTeardown.ts`](../test/creature/BoundedEvolveTeardown.ts)
unit-covers each branch with an injected clock, and
[`test/creature/EvolveDirBoundedTeardown.ts`](../test/creature/EvolveDirBoundedTeardown.ts)
drives `evolveDir` end to end with a worker whose `terminate()` never resolves,
one whose `terminate()` throws, and a replay drain that never settles —
asserting in every case that the run returns and the champion still reaches
`creatureStore`.

The off-main-thread primitive is covered by
[`test/NEAT/EventLoopWatchdog_test.ts`](../test/NEAT/EventLoopWatchdog_test.ts)
(Issue #4066). Its subprocess tests run each case in its own `deno run` child. A
child whose main thread spins in a synchronous loop and swallows `SIGTERM` exits
137 with the breach line on stderr. When no generation was set, the breach line
names `unknown`. After `disarm()` the child exits 0 without the line. A Worker
that cannot load (no read permission), or whose constructor throws, logs
`event-loop watchdog unavailable` and leaves only the in-process bound, so the
child exits 0; the no-read-permission case also checks that the breach line is
absent.

The arming by the training entry points (Issue #4067) is covered by
[`test/creature/EvolveFirstGenerationBusyLoop_test.ts`](../test/creature/EvolveFirstGenerationBusyLoop_test.ts),
which runs each entry point in a subprocess with a generation 1 that spins in a
synchronous loop and asserts exit 137 with the first-generation stderr line.
[`test/NEAT/HardDeadlineWatchdog_test.ts`](../test/NEAT/HardDeadlineWatchdog_test.ts)
pins the deadline arithmetic,
[`test/creature/EvolveRunWatchdog_test.ts`](../test/creature/EvolveRunWatchdog_test.ts)
covers arm, re-arm and disarm, and
[`test/creature/EvolveWatchdogWiring_test.ts`](../test/creature/EvolveWatchdogWiring_test.ts)
checks that each entry point arms, re-arms and disarms, including on error.

## 🔗 Related

- [`src/NEAT/HardDeadline.ts`](../src/NEAT/HardDeadline.ts) — the pure
  `computeHardDeadlineTS` helper, `HARD_DEADLINE_GRACE_MINUTES`, the abandon
  predicate `shouldAbandonInFlight`, and the over-run helpers
  (`hasTrainingOverrun`, `shouldStopStartingGenerations`).
- [`src/discovery/DiscoveryTimeout.ts`](../src/discovery/DiscoveryTimeout.ts) —
  `remainingTaskBudgetMinutes` honours `GRQ_TASK_DEADLINE_EPOCH` /
  `GRQ_TASK_MAX_SECONDS` when GRQ's `run_core.sh` exported them, and
  `resolveWallClockBudgetMinutes` applies it as a **clamp only**
  (`min(timeOutMinutes, envBudgetMinutes ?? timeOutMinutes)`, GRQ #4471): the
  env budget may shorten a discovery plan, never widen one past the
  `timeoutMinutes` the caller asked for.
- [CONFIGURATION_GUIDE.md](CONFIGURATION_GUIDE.md) — the full configuration
  surface, including `timeoutMinutes`.
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — what to do when a run does not stop
  when you expect it to.
