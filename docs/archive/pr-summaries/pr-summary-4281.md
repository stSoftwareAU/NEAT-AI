# PR summary — Issue #4281

## Summary

On 9.1.27, which carries both earlier fixes for this issue (#4287 and #4290), a
244 s main-thread stall in the `breeding` phase still read
`longestOperation=untracked; activeOperation=untracked`. The reason:
`neat.markPhase("breeding")` publishes an empty operation, and nothing else was
published while the main thread awaited the breeding batch or a worker's reply.
A block during that wait was therefore unnamed.

This PR publishes explicit wait labels:

- `src/NEAT/NeatEvolution.ts` reports `await-breeding` just before
  `await breedingPromise`.
- `src/breed/ParallelBreeding.ts` (`breedWithWorkers`) reports
  `await-breeding-reply` after each breed request is dispatched, and again when
  a worker queue runs out of pairs. Without the second report, a finished queue
  left a stale `parent-selection` label published while other replies were still
  pending.

A breeding stall now reads `activeOperation=operation=await-breeding …` or
`await-breeding-reply`, which says the main thread was waiting rather than in a
breeding step. The closing field log is still outstanding. Part of #4281

## Spec

### Intent and Rationale

- Item 1 of the Definition of done asks the stall line to name the active
  operation. The 9.1.27 log showed that breeding's waits were the remaining
  unnamed span.
- A wait label is the truthful name for that span. The main thread runs no
  breeding step while it awaits, so the block was other event-loop work: a
  worker message being received, another task's handler, or garbage collection.

### Essential Design Decisions

- The labels go through the existing `EvolutionWork.report` path, so they use
  the same `operation=… generation=… progress=…` shape as every other label and
  need no watchdog change.
- `markPhase("breeding")` still clears the label when the phase starts. The wait
  label is published right before the await, so the cheap mutator setup between
  them reads as `untracked`, as it does today.
- After the last queue finishes, `await-breeding-reply` stays published through
  the short bookkeeping before `markPhase("mutation")` (batch filter, append,
  utilisation snapshot). `docs/TIMEOUTS.md` and the code comment say so rather
  than claiming the label always means a wait.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@842a553c7913 — since
  2026-12-15T03:06:17Z (issue opened). Classification: **partially superseded**.
  #4287 (`4d968411`) and #4290 delivered the stall-line fields, the per-step
  timings bench and two cheaper `fix()` paths. #4293 (Issue #4283) made seed
  finalisation yield. The other listed commits (#4276, #4274 and the customCost
  removal) remove unrelated options from `Neat.ts` and do not conflict. The
  record's NOT checked item is a log file name, not repository content.
- The 244 s figure and `untracked` labels come from the 2026-12-17 issue comment
  quoting `GRQ-11-nigel.log` (the private logs repo, revision `8dfbf73e`), which
  has since been overwritten. I could not see what actually blocked the main
  thread.
- The branch was the merged #4290 head. I fast-forwarded it to `Develop`
  (`842a553c`) before starting.

## Evidence

Backend-only change (diagnostic labels), so there is no UI evidence.

```mermaid
sequenceDiagram
    participant M as Main thread (evolve)
    participant Q as Worker queue (breedWithWorkers)
    participant W as Breeding worker
    M->>M: markPhase("breeding") — label cleared
    M->>M: report("await-breeding")
    M-->>Q: await breedingPromise
    Q->>W: breed(mother, father)
    Q->>Q: report("await-breeding-reply", progress=n)
    W-->>Q: reply
    Q->>Q: report("offspring-load") … next pair
    Q->>Q: no pairs left → report("await-breeding-reply")
    Q-->>M: batch resolved
    M->>M: markPhase("mutation")
```

## Reproduction

- **symptom** —
  `[Neat] main loop stalled for 243880ms … phase at last heartbeat: breeding, phase now: breeding; longestOperationMs=243880 longestOperation=untracked; activeOperation=untracked`
  (9.1.27, nigel@GRQ-11)
- **status** — `partial` — reason: the missing label was reproduced and fixed,
  but the 244 s block itself was not, because its cause is outside this host.
  - Both new tests failed against the unfixed base code.
  - In the `ParallelBreeding` test, the last label while a reply was pending was
    `breeding-serialisation`, not `await-breeding-reply`.
  - In the `evolve` test, `await-breeding was never published`: the breeding
    phase published only `offspring-load` and `parent-selection`.
  - Both tests pass after the change.
- **regression test** —
  `test/NEAT/EvolutionWorkCancellation.ts::breeding publishes await-breeding-reply while a worker's reply is pending (Issue #4281)`
  and
  `test/NEAT/EvolveBreedingPhaseMarks_test.ts::evolve: the wait for breeding results is published as await-breeding under breeding (Issue #4281)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The main-thread stall line names the active operation (e.g.
  `activeOperation=repair-compile …`), as the breach line already does.
  Regression test: a stall reported through `createHeartbeatBeat` with an
  operation set includes that operation — evidence:
  - `test/NEAT/EventLoopWatchdog_test.ts::createHeartbeatBeat: a stall names the active operation (Issue #4281)`
    (#4287)
  - the breeding wait labels in `src/NEAT/NeatEvolution.ts` and
    `src/breed/ParallelBreeding.ts`, with the two regression tests above (this
    diff)

  — reviewer: met
- **met** — Per-step timings for one mutation and one breeding on a synthetic
  creature of ~10.6k neurons and ~64k synapses (clone, operator, UUID hash,
  export, `fix()`, compile probe), recorded on this issue — evidence:
  `bench/GenerationStepsLargeCreature.ts`, and the two timing comments on #4281
  (per-step table, and per-stage `Offspring.breed` table) — reviewer: met —
  reason: the reviewer confirmed the bench exists but could not see the issue
  comments; they are on the issue.
- **partial** — The slow step is made cheaper, split, or moved off the main
  thread. Add a benchmark or bounded test at that creature size — evidence:
  #4287 (second `fix()` pass skipped), #4290 (dangling neurons removed in one
  core call), `bench/GenerationStepsLargeCreature.ts` — reviewer: partial —
  reason: the measured slow step, `fix()`, was made cheaper. The 244 s breeding
  block on 9.1.27 has an unknown cause, and this diff only makes it nameable:
  the next field stall line on a release with this PR is needed to identify it.
- **missing** — Closing evidence: a quoted portfolio@Mac-Ultra-M2 sampler log on
  the fixed release where generation 0 on ≥10k-neuron creatures completes with
  no `main loop stalled` line of 10 s or more — reviewer: missing — reason:
  external: once a release carries this PR, the portfolio@Mac-Ultra-M2 sampler
  must run generation 0 on a ≥10k-neuron seed. Its `Mac-Ultra-M2-portfolio.log`
  in the private logs repo must then be quoted with no `main loop stalled` line
  of 10 s or more. The 9.1.27 log on nigel@GRQ-11 still shows a 244 s stall.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

The repo has no `CODING-STANDARDS.md`, so the reviewer used `AGENTS.md` and
`docs/ENGINEERING_PRINCIPLES.md`. No violations.

- **clean** — Checked and compliant:
  - the review-enforced rules: Australian English, NEAT vs NEAT-AI terminology,
    "what" tests rather than "how" tests, and no timing APIs in tests
  - no `Deno.env` mutation in tests
  - test conventions, and the TDD red-before-green
  - logging policy
  - lint-suppression placement
  - error handling: `worker.breed` is still inside the same `try`/`catch`
  - the neuron UUID, creature UUID, semantic-version and synapse-identity
    invariants are untouched
  - CHANGELOG entry present

  No existing test expectation changed. The reviewer noted as optional that the
  docs overstated what a stall under `await-breeding-reply` means once the last
  queue finished. That is fixed in this diff (`docs/TIMEOUTS.md`,
  `src/NEAT/NeatEvolution.ts` comment).

## Test Plan

- **Added:**
  - `test/NEAT/EvolutionWorkCancellation.ts::breeding publishes await-breeding-reply while a worker's reply is pending (Issue #4281)`.
    A stub worker keeps the reply pending. While it does, the last label must be
    `{ operation: "await-breeding-reply", progress: "1" }`, recorded after
    `breeding-serialisation`. Once the reply resolves, the batch returns one
    child and the last label is still `await-breeding-reply`, not
    `parent-selection`.
  - `test/NEAT/EvolveBreedingPhaseMarks_test.ts::evolve: the wait for breeding results is published as await-breeding under breeding (Issue #4281)`.
    One real `evolve()` generation must publish `operation=await-breeding …`
    with `generation=` under `breeding`, after the breeding mark and before
    `mutation`.
- **Edited existing tests:** none.
- **Results**, all on the final head:
  - Both new tests failed on the base code and pass on the head.
  - Targeted run: `deno test --allow-all` over
    `test/NEAT/EvolutionWorkCancellation.ts`,
    `test/NEAT/EvolveBreedingPhaseMarks_test.ts`,
    `test/NEAT/NeatPhaseObserver_test.ts` and
    `test/NEAT/GenerationCancellation.ts` passed, 19 of 19.
  - Full gate:
    `./quality.sh --skip-discovery --rust-scorer-bin=<built rust_scorer>`, with
    `NEAT_AI_BACKPROP_LIB_PATH` pointing at `libneat_ai_backpropagation.so`
    built from NEAT-AI-Backpropagation `39ff513c` (the `NEW_ENGINE_REV` in
    `.github/workflows/native-backprop.yml`). It passed:
    `ok | 9829 passed (2 steps) | 0 failed | 45 ignored (20m38s)`.
- **Not run:**
  - Discovery checks (`--skip-discovery`). The NEAT-AI-Discovery library is not
    built on this host, and this change does not touch discovery.
  - No reproduction of a real multi-second breeding block. The labels are
    verified, but what will fill them in the field is not known.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
