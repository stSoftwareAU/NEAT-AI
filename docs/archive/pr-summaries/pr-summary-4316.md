# PR Summary: Issue #4316 — compact a fine-tuned creature in a worker

## Summary

Part of #4316.

Fine-tune's compaction is one synchronous NEAT-AI-core call. On a real fleet
creature it held the main thread for about 27 s, and nothing could interrupt it.
The core call now runs in a pool worker while fine-tune waits. The longest hold
of the main thread in one fine-tune drops from about 27 s to under 1 s, with the
same candidates.

The fleet logs and a reproduction now identify the 601 s freeze: three training
results settled at once, and each ran two full fine-tunes on the main thread
without a yield. #4395 split that work, and this change moves its compaction off
the main thread. The same situation held the thread for 362 s on v9.1.27 here,
and for 1.6 s on this branch.

- This covers the generation's fine-tune, its retry pairing and the fine-tune of
  a training result.
- The wait ends when the run is abandoned or its end time passes.
- The compaction itself is no faster. A fix for that belongs in NEAT-AI-core;
  see "Still open in NEAT-AI-core" below.

Earlier pull requests for this issue: #4326 added the sub-step labels, the
yields, the `restoreSource` indexes and the regression test. #4389 pinned a
faster core. #4395 split the fine-tune of a training result.

## Spec

### Intent and Rationale

- #4395 left one 26 s call on the main thread and said this repository could not
  split it. The issue also accepts moving the work off the main thread, and the
  core call takes and returns plain JSON, so a worker can run it.

### Essential Design Decisions

- Only the core call moves. The main thread still builds the request and turns
  the answer into creatures, through the same two functions as the inline route,
  so the two routes cannot drift apart.
- A worker that is training or running discovery is never chosen. The compaction
  would delay a training reply past its watchdog deadline, and discovery could
  delay the compaction for the rest of the run.
- With no eligible worker, the compaction still runs on the main thread.
- A failed worker compaction is logged as an error, and that fine-tune goes on
  without compaction candidates. Retrying it inline would bring the freeze back.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@db7cc828f6b4 — since
  2026-12-17T09:06:49Z (issue opened). Classification: partially superseded.
  That commit is #4395 itself. Items 1, 2, 4 and 5 are delivered; item 3 was
  partly open and item 6 needs a released version. `Develop` has since gained
  #4396 (Issue #4394), which changes `trainDir` finalisation and is merged into
  this branch. The only conflict was in `CHANGELOG.md`, where both entries are
  kept.
- The fleet logs quoted on the issue name `fine-tune-compact` stalls of 77 s to
  179 s, so that host runs the call several times slower than this one.
- Before #4395 a training result was fine-tuned inside whatever sub-step the run
  was yielding from, and the stall line billed it to that sub-step. So the
  `fine-tune-fix`, `fine-tune-tune` and `fine-tune-exact-zero` stalls on the
  issue do not mean those sub-steps are slow. See "What the 601 s freeze was".

## Evidence

```mermaid
sequenceDiagram
    participant M as Main thread
    participant W as Pool worker
    M->>M: build the request (fine-tune-compact)
    M->>W: compactVariants
    Note over M: waits (fine-tune-yield), timers and replies still run
    W-->>M: core's answer
    M->>M: load the candidates (fine-tune-compact)
    Note over M,W: the wait also ends on abandonment or at the end time
```

One training-result fine-tune (backtracked, then forward) on two creatures from
`GRQ-sampler/samples`, with a real worker isolate. Timings come from a shared
host and are indicative only.

| Creature                                          | Compaction | Total  | Longest hold of the main thread |
| ------------------------------------------------- | ---------- | ------ | ------------------------------- |
| `GRQ-3-1.json` (13,479 neurons, 65,314 synapses)  | inline     | 29.9 s | 27.69 s                         |
| `GRQ-3-1.json`                                    | worker     | 30.3 s | 0.97 s                          |
| `GRQ-11-1.json` (13,477 neurons, 65,306 synapses) | inline     | 29.6 s | 27.26 s                         |
| `GRQ-11-1.json`                                   | worker     | 29.8 s | 0.93 s                          |

Both routes gave candidates with the same creature UUIDs. For these creatures
none of those candidates was a compacted one, so the comparison of compacted
candidates rests on the isolate test in the Test Plan. The longest remaining
hold was `fine-tune-fix`.

### What the 601 s freeze was

The seven `GRQ-11-nigel.log` files quoted on the issue are still in the fleet
log repository's history. In them, every stall over 100 s with a fine-tune label
has training results finalising inside it, except the `fine-tune-compact` stalls
and three on 9.1.27 described below the table:

| Log (NEAT-AI)       | Stalled operation      | Held  | Results finalised in it |
| ------------------- | ---------------------- | ----- | ----------------------- |
| `8dfbf73e` (9.1.27) | `fineTuneImprovement`  | 601 s | 3                       |
| `4181545c` (9.1.27) | `fineTuneImprovement`  | 405 s | 2                       |
| `5554966d` (9.1.41) | `fine-tune-fix`        | 721 s | 3                       |
| `5554966d` (9.1.41) | `fine-tune-tune`       | 445 s | 3                       |
| `6fdb6bbd` (9.1.42) | `fine-tune-fix`        | 262 s | 1                       |
| `6fdb6bbd` (9.1.42) | `fine-tune-tune`       | 521 s | 2                       |
| `e81833ba` (9.1.68) | `fine-tune-fix`        | 108 s | 1                       |
| `e81833ba` (9.1.68) | `fine-tune-exact-zero` | 106 s | 1                       |

The other long fine-tune stalls on 9.1.27 (115 s, 122 s and 123 s) have none:
each is the first pairing of its generation, which starts with a compaction.
Each result ran two synchronous fine-tunes, so two compactions. The field times
fit that only loosely: 106 s to 262 s a result, against compactions of 77 s to
162 s in the same logs.

Not explained by this: `untracked` stalls of 12 s to 29 s, some of them between
fitness and fine-tune, and the breeding stalls (`offspring-load`, `SUB_CONN`),
which are not fine-tune.

Reproduced on two real fleet creatures, with a stub training worker. The trained
weights, scores and errors were made up, and all replies were ready at once,
which guarantees that the holds join up. On this branch three idle worker
isolates took the compactions. The third creature is `GRQ-3-1.json` with one
bias nudged:

| Code        | Results settling | Total   | Longest hold of the main thread |
| ----------- | ---------------- | ------- | ------------------------------- |
| v9.1.27     | 1                | 119.8 s | 119.8 s                         |
| v9.1.27     | 3                | 362.3 s | 362.3 s                         |
| this branch | 3                | 39.6 s  | 1.60 s                          |

Every run returned both variants for every result. Each case ran once, and the
two v9.1.27 runs overlapped, so read these as sizes, not precise timings. The
script was not kept, because it needs creatures from another repository.

### Still open in NEAT-AI-core

- **Owner:** stSoftwareAU/NEAT-AI-core, `neat-core/src/prune_cleanup.rs`,
  `can_repoint_onto`. It rescans every synapse for each edge a surplus constant
  moves, which is most of the 27 s.
- **Effect now:** it no longer freezes the main thread, but fine-tune still
  waits that long, and a slow host may reach its end time first.
- **Why it is not here:** this repository's manifest does not declare
  NEAT-AI-core as a dependency, so a push there is refused. A trial fix during
  the #4395 work cut the native call from 10.6 s to 2.14 s with byte-identical
  output. That patch was not kept.
- **Owner step:** file it in NEAT-AI-core with the worker's `route-issue`
  command. A search for the function and file names found no open core issue.

## Reproduction

- **symptom** — one fine-tune step freezes the main thread; the issue reports
  601 s on 9.1.27
- **status** — `partial` — reason: three results settling at once held the
  thread for 362 s on v9.1.27 and 1.6 s on this branch, on real fleet creatures.
  That is the 601 s pattern on a faster host with a stub training worker, not
  the fleet run itself
- **regression test** —
  `test/NEAT/FineTuneCompactionOffThread.ts::FindTunePopulation.make leaves the event loop running while a worker compacts, and asks once (Issue #4316)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The stall line names the sub-step (for example `fine-tune-compact`,
  `fine-tune-tune`, `fine-tune-fix`, `fine-tune-exact-zero`, `fine-tune-uuid`,
  `fine-tune-restore`), so the next log identifies the slow part — evidence:
  `test/NEAT/FineTuneCooperative.ts` (from #4326) — reviewer: met
- **met** — `fineTuneSteps` yields and re-checks admission between those
  sub-steps, not only between candidates — evidence:
  `test/NEAT/FineTuneCooperative.ts` (from #4326) — reviewer: met
- **met** — The slow part is identified from a field log or a reproduction, then
  made cheaper, split, or moved off the main thread — evidence:
  `src/compact/OffThreadCompaction.ts`,
  `test/NEAT/FineTuneCompactionOffThread.ts`, #4395, and "What the 601 s freeze
  was" above — reviewer: met. Limits it noted: with no eligible worker the
  compaction still holds the main thread, and the reproduction uses made-up
  training results
- **met** — `restoreSource` indexes synapses by `(from, to)` and neurons by
  uuid, with identical results. It keeps the #3873 rule that refuses an
  ambiguous `IF` pair — evidence: `test/blackbox/RestoreSourceIndexed.ts` (from
  #4326) — reviewer: met
- **met** — Regression test that would have caught this: a fake clock charged
  for `compactVariants`, `fix()` and `finaliseExactZero`, not just random draws.
  It asserts that the largest heartbeat gap stays within one sub-step, and that
  no further sub-step starts once the end time passes — evidence:
  `test/NEAT/FineTuneCooperative.ts` (from #4326) — reviewer: met
- **missing** — Closing evidence: a quoted nigel@GRQ-11 or rocket@GRQ-3 sampler
  log on the fixed release with a `[Timing]` line on creatures of 10k+ neurons,
  no `fine-tune` stall of 10 s or more, and no `[checkin-reserve] overrun`
  caused by fine-tune — reviewer: missing — reason: external: after this is
  released and GRQ runs it, an operator quotes that sampler log from either host
  on the issue. The newest one is from 9.1.68, before #4389 and #4395 as well
- **unrequested** — A failed worker compaction is logged and the fine-tune goes
  on without compaction candidates — reviewer: unrequested — reason: the new
  route can fail in ways the inline call could not, and retrying inline would
  bring the freeze back

The Spec reviewer also listed a one-sentence edit to the #4395 summary. This
file replaces that summary.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

This repository has no `CODING-STANDARDS.md`, so the reviewer used `AGENTS.md`
and `docs/ENGINEERING_PRINCIPLES.md`.

- **violation** — principle 1, test first: the choice between the fast and heavy
  pools had no test — evidence: `src/compact/OffThreadCompaction.ts:52` —
  reason: fixed in this diff, with a test that failed when that choice was
  removed
- **clean** — no second implementation of the compaction, UUID-only payload,
  creature and neuron identity, semantic version, logging, dependencies,
  spelling, late replies and unhandled rejections
- Optional points fixed in this diff: what a `fine-tune-yield` stall can mean,
  an outdated sentence in `docs/TIMEOUTS.md`, the pool-choice comment and the
  failure message.
- Optional points left: after the end time an abandoned compaction keeps its
  worker busy until it finishes, so a breeding request sent there waits, and a
  teardown in that window counts the worker as unanswered. Breeding and
  evaluation requests already behave that way.

## Test Plan

- Before `Develop` was merged in,
  `./quality.sh --skip-discovery --rust-scorer-bin=…`: exit 0, **10,036 passed,
  0 failed, 45 ignored**. That host had no native scorer or trainer, so both
  were built from their default branches.
- The pool-choice test, the failure message and some comment and documentation
  wording came after that run. The new file, the two cooperative fine-tune files
  and `test/blackbox/FineTune.ts` and `test/blackbox/Retry.ts` were then re-run:
  47 passed, 0 failed.
- On the merged code: `deno fmt --check`, `deno lint src test bench mod.ts` and
  `deno check` pass. The new file, the two cooperative fine-tune files and the
  four `test/architecture/training/` files that #4396 added or changed: 79
  passed, 0 failed. The full suite was not re-run here.
- `test/NEAT/FineTuneCompactionOffThread.ts` (new, 10 tests). With the worker
  route switched off, the six tests of waiting, retry, training result, end time
  and failure (two) failed; the other three then in the file passed, as they
  should. It covers:
  - a real worker isolate giving the same candidates as the inline route, and
    none for a creature with nothing to compact;
  - timers still firing while the reply is held back, and one request however
    many pairings there are;
  - the retry pairing and the training result;
  - the end time passing during the wait, with a control that waits and uses the
    answer, and a late failure that is not an unhandled rejection;
  - an error reply and a rejection, each logged with its cause;
  - which worker is chosen, within a pool and between pools;
  - the inline route when no worker is eligible.

Edits to existing tests, with no assertion or expected value changed: the worker
pool stubs in `test/NEAT/ScheduledTrainingIterations.ts`,
`test/NEAT/ScheduledTrainingLogLine.ts`,
`test/NEAT/ScheduledTrainingOutputWeights.ts`,
`test/NEAT/SchedulingRepeatGuard.ts`,
`test/NEAT/TrainingResultFineTuneCooperative.ts`,
`test/NEAT/TrainingTaskCapture.ts`, `test/NEAT/TrainingTaskDeadlineImmutable.ts`
and `test/NEAT/UnmeasuredTimeoutNotScored.ts`, and in
`scripts/native_deadline_probe.ts`, gain a `selectShortTaskWorker` that offers
no worker. They keep testing the inline route.

Not checked: any fleet host, a whole evolution run on a fleet creature, and the
Discovery library step (`--skip-discovery`).
