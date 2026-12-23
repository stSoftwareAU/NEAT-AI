# PR Summary: Issue #4316 — compact a fine-tuned creature in a worker

## Summary

Part of #4316.

Fine-tune's compaction is one synchronous NEAT-AI-core call. On a real fleet
creature it held the main thread for about 27 s, and nothing could interrupt it.
The core call now runs in a pool worker while fine-tune waits. The longest hold
of the main thread in one fine-tune drops from about 27 s to under 1 s, with the
same candidates.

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
  2026-12-17T09:06:49Z (issue opened). Classification: partially superseded. The
  head of `Develop` is #4395 itself. Items 1, 2, 4 and 5 are delivered; item 3
  was partly open and item 6 needs a released version.
- The fleet logs quoted on the issue name `fine-tune-compact` stalls of 77 s to
  179 s, so that host runs the call several times slower than this one.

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
- **status** — `partial` — reason: a 27 s hold in the compaction was reproduced
  on two real fleet creatures and is gone after the change, but the 601 s freeze
  itself was not reproduced here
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
- **partial** — The slow part is identified from a field log or a reproduction,
  then made cheaper, split, or moved off the main thread — evidence:
  `src/compact/OffThreadCompaction.ts`,
  `test/NEAT/FineTuneCompactionOffThread.ts` and the table above — reviewer:
  partial — reason: external: the reproduced slow part now runs off the main
  thread whenever a worker is eligible, but the 601 s freeze was not reproduced,
  so only a sampler log from nigel@GRQ-11 on the release with this change can
  show that nothing else is slow there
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
  on the issue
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

- `./quality.sh --skip-discovery --rust-scorer-bin=…`: exit 0, **10,036 passed,
  0 failed, 45 ignored**. This host has no native scorer or trainer, so both
  were built from their default branches.
- The pool-choice test, the failure message and some comment and documentation
  wording came after that run. The new file, the two cooperative fine-tune files
  and `test/blackbox/FineTune.ts` and `test/blackbox/Retry.ts` were then re-run:
  47 passed, 0 failed.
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
