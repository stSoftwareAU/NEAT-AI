# PR Summary — Issue #4328

## Summary

The two frozen-training tests in `test/transfer/Checkpoint.ts` now start from a
fixed creature the trainer is sure to move, so they no longer fail at random
with `the unfrozen parts trained`. Both assertions are kept and nothing is
skipped. Test-only change. Closes #4328.

## Spec

### Intent and Rationale

- The cause is the random **output squash**, not only random weights.
  `new Creature(2, 1, …)` picks the output squash at random. In every failing
  start captured, the output squash was `ReLU` or `ReLU6`, the pre-activation
  was negative and the output was `0`. The gradient is zero there, so the Rust
  trainer changed nothing.
- The fix gives the start the issue asks for: a new `pinTrainableStart` helper
  sets zero biases, input→hidden weights of 0.5, hidden→output weights of 0.1
  and an `IDENTITY` output. On the one sample (input 0.5, 0.5; target 1) the
  hidden activations are `tanh(0.5)` and the output is about 0.09, which has a
  non-zero gradient on every unfrozen weight and bias.

### Essential Design Decisions

- The helper runs before the freezing loops, so each test freezes the same parts
  it froze before. `assertTrainingKeepsFrozen` is unchanged.
- The helper asserts that the output squash really is `IDENTITY` after
  `setSquash`. `Neuron.setSquash` follows `Activations.getFixedOutputSquash()`,
  so if an output pin is ever active, this assertion fails loudly and the random
  start cannot quietly come back.
- `delete creature.uuid` after the edits follows the AGENTS.md rule that every
  in-process mutation sheds the creature's identity.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@6698f56b1495 — since
  2026-12-18T05:50:52Z (issue opened) — 1 overlapping, 0 cited by an owner, 0
  delivered by this issue. Classification: **actionable**. The one listed commit
  (#4326, Issue #4316) touches only `deno.json` among the named files, not
  `test/transfer/Checkpoint.ts`. `EvolutionWork.ts` and `RestoreSource.ts` are
  named in the issue only as #4326's scope, and this fix does not depend on
  them.
- Measured on base with the pinned engine (`39ff513c`, built locally): a scratch
  loop of 200 random starts gave 7 that trained nothing. Each failing start had
  a ReLU-family output sitting at 0.

## Evidence

Backend/test-only change; there is no UI. The evidence is the before/after
repeat runs below and the full gate.

## Reproduction

- **symptom** — `AssertionError: the unfrozen parts trained` from
  `training keeps frozen synapses' weights and marks` /
  `training keeps frozen neurons' biases and marks`, now and then.
- **status** — `verified` — I ran
  `deno test -A --config ./deno.json --filter "frozen" test/transfer/Checkpoint.ts`
  64 times, 8 at a time, with `NEAT_AI_BACKPROP_LIB_PATH` set to the engine
  built at `39ff513c`. On the unfixed base, 4 of 64 runs failed with
  `the unfrozen parts trained`. After the fix, 0 of 64 failed (every run
  reported 5 passed, 0 failed).
- **regression test** —
  `test/transfer/Checkpoint.ts::training keeps frozen synapses' weights and marks`
  and
  `test/transfer/Checkpoint.ts::training keeps frozen neurons' biases and marks`

## Test Plan

- Edited `test/transfer/Checkpoint.ts`:
  - Added `pinTrainableStart`; both frozen-training tests call it right after
    construction.
  - No assertion was removed or weakened: the frozen half (bit-identical values,
    marks kept) and the trained half (`trainedParts > 0`) are unchanged.
  - The fixed start makes the trained half deterministic. It still fails if the
    trainer moves no unfrozen value, because the start has a non-zero gradient
    on every unfrozen part.
- `deno test -A --config ./deno.json test/transfer/Checkpoint.ts`: 18 passed, 0
  failed.
- 64 repeat runs of `--filter "frozen"`: 0 failed (4 of 64 failed on base).
- `NEAT_AI_BACKPROP_LIB_PATH=<engine 39ff513c> ./quality.sh --skip-discovery < /dev/null`:
  exit 0, `9860 passed (2 steps) | 0 failed | 45 ignored`.
- The full `./quality.sh` (without the skip) stopped at step 6/10 with
  `❌ Discovery library file not found`. The container has the
  `neat_ai_discovery` CLI (v0.74.384) but not its library file. This is a fault
  in the worker environment, not in this change, so the discovery step was
  skipped for this run.

<!-- vibe-quality-gate-skipped reason="discovery step only: the container lacks the NEAT-AI-Discovery library file; every other step ran with --skip-discovery and passed (9860 passed, 0 failed)" -->

What was not done: none beyond the skipped discovery step above. The flake is
random, so 0 failures in 64 post-fix runs is evidence, not proof. Proof comes
from the reasoning that the fixed start always has a gradient.
