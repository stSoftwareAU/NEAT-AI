## Summary

Make generation construction cooperative within mutation batches and
deduplication retries, discard abandoned breeding replies, and publish the next
population only after deduplication finishes. Add operation details readable by
the independent watchdog while the main thread is blocked. Closes #4219.

## Spec

### Intent and Rationale

- Fallback breeding chained microtasks, preventing deadline timers from running.
  The existing mutation yield between creatures also left whole mutation batches
  and deduplication retries synchronous.
- Reuse the abandonment epoch and `BoundedEvolveTeardown`; keep the previous
  population available for its checkpoint until the candidate population is
  ready.

### Essential Design Decisions

- Preserve the separate first-generation allowance: a six-minute run gets a
  36-minute first-generation bound and a further five-minute watchdog margin.
- Synchronous and cooperative mutation drain the same generator. Cooperative
  construction checks abandonment at boundaries and uses ten-millisecond time
  slices, avoiding a timer submission for every tiny operation.
- Ignore abandoned worker replies before loading offspring or reading parents.
  Late generation continuations use a private scored champion snapshot.
  Training, discovery and replay discard reporting remains in the common
  abandonment path.
- Only a generation abandoned during construction (breeding, mutation or
  deduplication) is marked `constructionAbandoned`; `evolveDir`, `evolveEnv` and
  `evolveRL` do not bank it. A generation abandoned while fitness was in flight
  (Issue #4052) keeps its documented contract: its real result still reaches
  `finishGeneration`, which adopts the champion. A construction abandon marks
  the watchdog `untracked`, clearing the operation detail, so a stall in
  teardown is not blamed on the last operation: `NeatEvolution` does it on its
  abandoned return, `populatePopulation` does the same when it finishes, and
  `evolveDir`, `evolveEnv` and `evolveRL` do it themselves when the deadline
  race or a construction abandon ends the loop, because the abandoned `evolve()`
  may be parked on a held worker reply and never resume to do it.
  `docs/TIMEOUTS.md` documents the sixth, last breach-line field
  `activeOperation=<detail|untracked>`: at most 255 characters, and it may
  contain spaces.
- Phase attribution: with a worker pool it is unchanged. `parent-selection`
  covers ranking, breeding-quota allocation and each worker's first pair
  (selection, father copy and request export), which is pulled synchronously
  (only an already-abandoned run is refused) so the Issue #2314 overlap of
  worker breeding with result processing is preserved. Every later pair yields
  to the event loop first and is selected under `breeding`, with
  `activeOperation` naming the step. The behaviour change is the main-thread
  fallback with no worker pool, where every pair, the first included, is now
  selected under `breeding`. `docs/TIMEOUTS.md` and the `NeatEvolution` comments
  describe this.
- Individual operators, repair and hashing remain synchronous. Cancellation can
  wait for the current operation; the independent watchdog remains the final
  backstop. The synthetic results do not establish the original field cause.

### Undiscoverable Facts

- Intent revalidation: clear — reviewed Develop@188f03abe1c5 — since
  2026-12-06T22:40:54Z (issue opened) — 0 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. `INTENT.md` is
  absent.
- The production creature is unavailable. Its reported 857,526 ms / 183,465 ms /
  814,394 ms stalls were not recreated. Exit 137 accompanied by the watchdog
  breach line is its SIGKILL, not evidence of OS OOM.
- Validation used a temporary build of NEAT-AI-scorer 1.1.116, revision
  `00734b0403a1104efbd5225bd0e1c11e3e6b96d1`. Graft tools were not exposed;
  inspection used local reads and GitHub CLI.

## Evidence

Backend-only change. Deterministic tests stop work within one mutation batch,
discard a late worker reply without starting offspring loading, preserve the
committed checkpoint and restored caller, and retain synchronous/MCMC parity.
The scheduler test queues a real timer and shows it is serviced at the first
cooperative boundary, is not waited for inside the ten-millisecond slice, and is
serviced once that slice is consumed.

```mermaid
flowchart LR
    S[Breed, mutate and deduplicate private candidates] --> A{Abandoned?}
    A -- yes --> D[Discard candidate changes]
    A -- no --> C[Commit after deduplication]
    D --> T[Bounded teardown persists last committed population]
    C --> T
    S -. shared operation detail .-> W[Independent watchdog]
```

Indicative timings on a shared aarch64 host, **not performance gates**:

| Synthetic profile                            | Observed result                                                                                                                                                                                                                                                             |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bench/GenerationSynchronousProfile.ts 9600` | 9,612 neurons / 67,200 synapses; registration 23.80 ms, parent selection 0.06 ms, compatible father 43.06 ms, export 7.95 ms, import 27.64 ms, successful crossover 362.18 ms, mutation operators 17–244 ms, repairs 277–609 ms, hashes 15–32 ms, deduplication 1,150.62 ms |
| `bench/PruneSynapseProductionScale.ts`       | Existing mixed-activation fixture: settled `SUB_CONN` averaged 2.5 s at 4,107 neurons and 7.0 s at 6,157 neurons                                                                                                                                                            |

Operation labels distinguish parent selection, compatible-father construction,
serialisation, crossover stages, mutation operators, repair and hashing. Debug
lines use `getLogger()`; the watchdog also reads the latest bounded detail from
shared memory, independently of main-thread message delivery.

## Reproduction

- **symptom** — generation-zero construction starved timer callbacks for
  minutes, delaying abandonment until the independent watchdog killed the
  process.
- **status** — `partial` — reason: the production creature is unavailable and
  the original multi-minute stall was not reproduced. The timer-starvation and
  premature-publication regressions were red on base and green after the fix.
- **regression test** —
  `test/creature/GenerationCancellationIntegration.ts::generation cancellation: breeding-yield completes teardown and exits`
  failed on base with `consecutive breeds starved the event loop`.
- **regression test** —
  `test/NEAT/GenerationCancellation.ts::evolve: cancellation during deduplication preserves the committed population`
  failed on base with `abandoned generation replaced the committed population`.
- **regression test** —
  `test/NEAT/AbandonedCommitKeepsPreviousPopulation_test.ts` failed on base
  because the checkpoint did not contain the last committed genomes.

## Test Plan

- Focused run across the changed and affected test files (see below): passed. It
  includes breeding, deduplication, mutation, deadline and teardown regressions,
  plus `test/creature/NeuronUuidStability.ts` and
  `test/creature/SemanticVersionStability.ts`.
- `./quality.sh --check-only` and `./quality.sh --lint-only`: **passed**,
  including repository-wide formatting, linting, type checking and Bash syntax.
- Added `test/NEAT/GenerationCancellation.ts`,
  `test/NEAT/EvolutionWorkCancellation.ts` and `test/NEAT/CooperativeYield.ts`:
  deadline allowances, safe cancellation, late completions, MCMC parity and a
  queued timer being serviced at cooperative boundaries.
- Added `test/creature/GenerationCancellationIntegration.ts` and its real
  evolution fixture `test/creature/fixtures/GenerationCancellationFixture.ts`:
  fallback timer responsiveness, cancellation during breeding/mutation/dedup,
  checkpoint contents, normal completion and natural process exit. Each child
  has a separate 60-second hang guard.
- Extended `test/NEAT/EventLoopWatchdog_test.ts` with blocked-main-thread
  operation reporting and stale-detail clearing. Existing suffix assertions now
  include the operation field; heap, phase and kill assertions remain.
- Extended `test/creature/EvolveWatchdogWiring_test.ts` with cancellation before
  the deadline poll for all three evolution entry points, an in-fitness abandon
  whose result still counts a generation (Issue #4052), and the watchdog being
  left `untracked` with no operation detail after an abandon in breeding,
  mutation or deduplication, including when the deadline race ends the run while
  generation 2's `evolve()` is held in deduplication and never resumes (red
  without the mark in the entry points). Existing coarse phase ordering remains
  checked separately from the additional operation details.
- Updated `test/NEAT/AbandonedCommitKeepsPreviousPopulation_test.ts`: because
  publication now follows deduplication, teardown legitimately disposes previous
  population copies. Replace the obsolete post-teardown liveness expectation
  with exact committed checkpoint genomes and validation of the restored caller
  after the late continuation. The revised checkpoint assertion was red on base.
- Updated `test/creature/EvolveDirGenerationTwoAbandonCaller_test.ts` comments
  and terminology for the private proposal; its behaviour assertions remain.
- Updated hooks in `test/NEAT/EvolveAbandonedDiscoveryReplayDiscard_test.ts` and
  `test/NEAT/EvolveAbandonedTrainingResultDiscard_test.ts` to the cooperative
  mutation entry point, forwarding its work controller. All discard, completion,
  identity and normal-commit assertions remain.
- The first full gate found an incompatible deduplication return type; the
  existing `Promise<void>` contract was restored. The second full run was
  interrupted during the long convergence suite to replace per-boundary timers
  with time slices. Neither full run is reported as passed. Final focused and
  repository-wide fast checks above passed after those corrections.

<!-- vibe-quality-gate-skipped required="1080s" remaining="536s" -->

<!-- deno-fmt-ignore -->
**Full quality gate skipped — not enough run budget.** The full gate is skipped: it needs 1080s (gate assumed 15m plus 180s to fix, commit and push) and only 536s of run budget remain. The targeted checks (formatter, linter, type check and the tests covering the change) were run instead; the worker runs the full gate again before the PR is raised.

## Merge verification

Full quality execution on the final revision, required CI and code review remain
pending. On this host, resume with
`./quality.sh --rust-scorer-bin=/var/tmp/vibe-cargo-target/NEAT-AI-a155970c/release/rust_scorer < /dev/null`.

Not checked: the original production reproduction, full suite on the final
revision, optional native Discovery and GPU lanes. Individual synchronous
operations can still delay cooperative cancellation until they return.
