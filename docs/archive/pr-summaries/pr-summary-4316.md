## Summary

Fine-tune no longer runs a whole candidate between yields. `fineTuneSteps` now
yields, and its driver re-checks admission, before each sub-step: the
compaction, each `tuneRandomize`, and each candidate's `fix()`, exact-zero
finalisation, memetic prune and UUID hash. Each sub-step is reported by name, so
the stall line reads `operation=fine-tune-fix …` instead of only
`fineTuneImprovement`. `make` also reports `fine-tune-restore` before
`restoreSource` and `fine-tune-uuid` before it hashes the population, which used
to show as `untracked` or as the previous label. `restoreSource` now looks
neurons up by uuid and synapses by `(from, to)` through maps built once per
call, instead of scanning per memetic row. The slow part of the 601 s step is
not yet identified, and the closing field log cannot come from this PR. Part of
#4316.

## Spec

### Intent and Rationale

- #4231 made fine-tune yield between candidates but never bounded a candidate.
  Splitting at the sub-step boundaries the issue names gives both the admission
  check and the stall label that granularity, without changing which candidates
  are made (the sync `fineTuneImprovement` drains the same generator).
- `restoreSource` was quadratic in memetic rows × synapses. Indexing is the
  smallest change that keeps its results.

### Essential Design Decisions

- The generator yields the label of the sub-step it is **about to** run.
  `runStepsCooperatively` (now generic, with an `onStep` callback) reports it,
  then checks admission and yields before `next()` runs it. So no sub-step
  starts once the end time has passed, and a stall inside a sub-step carries its
  label.
- Sub-steps are reported against the fittest creature, so `neurons=` and
  `synapses=` give the fittest's size, not each candidate's.
- No extra yield was added around `restoreSource` or the population hash loop.
  They are labelled only, so the existing yield-count tests keep their meaning.
- `restoreSource`'s index keeps the first neuron per uuid (as `find` did), adds
  re-added synapses to the index (as the old filter over the live array saw
  them), and still refuses an ambiguous `IF` pair (#3873).

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@29b8fa39812e — since
  2026-12-17T09:06:49Z (issue opened). Classification: **actionable**. The
  worker's check could not resolve the bare file names. The branch base is
  Develop@29b8fa39, and the issue says `src/blackbox` and `EvolutionWork.ts`
  were unchanged at `a8458afb`. I did not list commits with `gh api` per file,
  so that half of the check is unverified.
- Which sub-step took 601 s is not known. The issue's own measurements on a
  synthetic fixture top out at 7.9 s per step. The new labels are what lets the
  next field log name it.

## Evidence

Backend-only change.

```mermaid
sequenceDiagram
    participant D as runStepsCooperatively
    participant G as fineTuneSteps
    participant W as work (watchdog / admission)
    loop each sub-step
        D->>W: abandoned()? then yield a task turn
        D->>G: next()
        G-->>D: runs previous sub-step, yields "fine-tune-fix" (next one)
        D->>W: report("fine-tune-fix", fittest)
    end
```

Red against the unfixed code (the base `FineTune.ts`, `EvolutionWork.ts` and
`FineTunePopulation.ts` restored, new tests kept):

```text
the heartbeat gapped 2346ms, over the 2000ms bound (one fix() or compactVariants() is modelled as 1500ms)
no operation=fine-tune-compact was reported; operations were ["operation=fineTuneImprovement generation=0 progress=0/17 neurons=72 synapses=500", …]
fine-tune-restore was not reported: ["operation=fineTuneImprovement generation=0 progress=0/7 neurons=3 synapses=2", …]
positive control: the uncapped run must report a sub-step at or after 4000ms, reports were []
```

Issue numbers cited as provenance in the diff: #4231: the closed fine-tune
freeze issue this one recurs from; #3873: synapse identity `(from, to, type)`;
#4316: this issue.

## Reproduction

- **symptom** — one `fineTuneImprovement` operation held the main thread for 601
  s on nigel@GRQ-11:
  `[Neat] main loop stalled for 606153ms …
  longestOperationMs=601415 longestOperation=operation=fineTuneImprovement
  generation=1 progress=0/4 neurons=13252 synapses=64147`
- **status** — `partial` — reason: the regression tests were observed failing
  against the unfixed code and passing after the fix, but on a fake clock that
  charges `fix()`, `compactVariants()` and random draws. The real 601 s step was
  not reproduced, because the field creature is not available and the issue's
  same-size synthetic fixture tops out at 7.9 s per step.
- **regression test** —
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make keeps the heartbeat gap within one sub-step when fix() and compactVariants() cost time (Issue #4316)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The stall line names the sub-step (for example `fine-tune-compact`,
  `fine-tune-tune`, `fine-tune-fix`, `fine-tune-exact-zero`, `fine-tune-uuid`,
  `fine-tune-restore`), so the next log identifies the slow part — evidence:
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make reports each fine-tune sub-step by name, with its creature's size (Issue #4316)`,
  `…::FindTunePopulation.make reports fine-tune-restore before the first compaction when the fittest carries a memetic record (Issue #4316)`
  — reviewer: met
- **met** — `fineTuneSteps` yields and re-checks admission between those
  sub-steps, not only between candidates — evidence: `src/NEAT/EvolutionWork.ts`
  (`runStepsCooperatively`), `src/blackbox/FineTune.ts` (`fineTuneSteps`),
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make starts no fine-tune sub-step once the run's end time has passed (Issue #4316)`
  — reviewer: met
- **partial** — The slow part is identified from a field log or a reproduction,
  then made cheaper, split, or moved off the main thread — evidence:
  `src/blackbox/FineTune.ts` (each candidate split into sub-steps),
  `src/blackbox/RestoreSource.ts` (made cheaper) — reviewer: missing — reason:
  the 601 s sub-step is not identified (no field log on a labelled release, and
  the issue's same-size fixture does not reproduce it); the candidate is split
  and the restore made cheaper, and the next field log names the slow sub-step.
  The reviewer said "missing", because splitting is groundwork and not
  identification. I recorded `partial` because the "split" half is delivered.
- **met** — `restoreSource` indexes synapses by `(from, to)` and neurons by
  uuid, with identical results. It keeps the #3873 rule that refuses an
  ambiguous `IF` pair — evidence: `src/blackbox/RestoreSource.ts`,
  `test/blackbox/RestoreSourceIndexed.ts` — reviewer: met
- **partial** — Regression test that would have caught this: a fake clock
  charged for `compactVariants`, `fix()` and `finaliseExactZero`, not just
  random draws — evidence:
  `test/NEAT/FineTuneCooperative.ts::FindTunePopulation.make keeps the heartbeat gap within one sub-step when fix() and compactVariants() cost time (Issue #4316)`,
  `…::FindTunePopulation.make starts no fine-tune sub-step once the run's end time has passed (Issue #4316)`
  — reviewer: partial — reason: `finaliseExactZero` is not charged. It is a
  module function with no injection seam, and the scenario's candidates carry no
  alignment probes, so it does not run there. The end-time test now covers every
  reported sub-step label, not only fix and compaction.
- **missing** — Closing evidence (please don't close on inspection this time): a
  quoted nigel@GRQ-11 or rocket@GRQ-3 sampler log on the fixed release —
  reviewer: missing — reason: external: a fleet host must run a sampler Learn on
  a release that contains this change, and its log (a `[Timing]` line, no
  `fine-tune` stall of 10 s or more, no fine-tune `[checkin-reserve] overrun`)
  must be quoted on the issue.
- **unrequested** — `isFineTuneOperation` in `test/NEAT/FineTuneCooperative.ts`
  now matches only `operation=fineTuneImprovement|retry` — reviewer: unrequested
  — reason: the new `fine-tune-*` reports would otherwise count as pairings and
  trip the existing #4231 pairing-count tests early; their assertions are
  unchanged.
- **unrequested** — `fine-tune-uuid` reported before `make` hashes the
  population — reviewer: unrequested — reason: raised by the Spec reviewer
  itself. Without it, a stall in that loop would be named `fine-tune-restore`.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Principle 3 / AGENTS.md "no asserting a specific internal
  method was called": the end-time test asserted when `fix()` and
  `compactVariants()` were called — evidence: `test/NEAT/FineTuneCooperative.ts`
  — reason: fixed in this diff (it now asserts on the reported sub-step labels
  and the fake clock when `make` resolves; the method patch is only the cost
  model)
- **clean** — Checked: the review-enforced rules (principle 3 "what" tests, no
  timing APIs in tests, Australian English), no `Deno.env` mutation, test file
  naming, logging policy, typed errors, neuron and creature UUID provenance,
  synapse identity (#3873), semantic version, and no TypeScript fallback. The
  changed `isFineTuneOperation` helper still fails without the #4231 admission
  code. This repository has no `CODING-STANDARDS.md`, so the reviewer read
  `docs/ENGINEERING_PRINCIPLES.md` and `AGENTS.md`. Optional notes taken: the
  memetic copy is now billed to `fine-tune-fix`, and the population hash is
  labelled.

## Test Plan

- `test/NEAT/FineTuneCooperative.ts`, added:
  - `FindTunePopulation.make keeps the heartbeat gap within one sub-step when fix() and compactVariants() cost time (Issue #4316)`:
    `fix()` and `compactVariants()` are charged 1,500 ms each on the fake clock,
    plus the existing per-draw charge. The largest heartbeat gap must stay
    within 2,000 ms (it is 1,503 ms when fixed, 2,346 ms unfixed). It must
    produce the same candidates as a thread-holding run.
  - `FindTunePopulation.make starts no fine-tune sub-step once the run's end time has passed (Issue #4316)`:
    some sub-step is reported before the end time. Nothing is reported after the
    first label at or past the end time. The clock when `make` resolves equals
    that label's time and is within one sub-step of the end time.
  - `FindTunePopulation.make reports each fine-tune sub-step by name, with its creature's size (Issue #4316)`:
    asserts compact, tune, fix, prune and uuid. `fine-tune-exact-zero` is not
    reached, because there are no probes.
  - `FindTunePopulation.make reports fine-tune-restore before the first compaction when the fittest carries a memetic record (Issue #4316)`.
- `test/NEAT/FineTuneCooperative.ts`, edited: `runDrawChargedFineTune` gains a
  `chargeSubSteps` option and records reports. `isFineTuneOperation` is narrowed
  to the pairing reports (`fineTuneImprovement`, `retry`). The new sub-step
  reports are not pairings. The two tests that use it keep their assertions
  (exactly one pairing after an abandon, none past the end time).
- `test/blackbox/RestoreSourceIndexed.ts`, added: biases and weights land on the
  named neurons and synapses. A missing pair is re-added once, and two rows for
  the same missing pair give one synapse with the later weight. An `IF` fed by
  one source in two roles returns `undefined`, against a control on an
  unambiguous pair. Unresolvable rows return `undefined`. These tests pass on
  the unindexed code too: they pin behaviour that this refactor keeps.
- Targeted: `test/NEAT/FineTuneCooperative.ts` and
  `test/NEAT/FineTuneEvolveDirFakeClock.ts` gave 19 passed, 0 failed on the
  head.
- `./quality.sh --rust-scorer-bin=<built rust_scorer>` with
  `NEAT_AI_BACKPROP_LIB_PATH` set, on the head, passed: 9849 passed, 0 failed,
  45 ignored. This host has neither native dependency, so both were built from
  NEAT-AI-scorer and NEAT-AI-Backpropagation in `/tmp`. NEAT-AI-Discovery is not
  present, so the gate skipped its discovery build as usual.
- Not done: no work-count test for `restoreSource`'s index, and no bench.
