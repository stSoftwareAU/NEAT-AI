# PR Summary — Issue #4328

## Summary

The two frozen-training tests in `test/transfer/Checkpoint.ts` now start from a
fixed creature the trainer is sure to move, so they no longer fail at random
with `the unfrozen parts trained`. Both assertions are kept and nothing is
skipped. Test-only change. Closes #4328.

## Spec

### Intent and Rationale

- The cause is the random **output squash**, not only random weights.
  `new Creature(2, 1, …)` picks the output squash at random, and some squashes
  leave a random start with no gradient. In every failing start I captured, the
  output squash was `ReLU` or `ReLU6`, the pre-activation was negative and the
  output was `0`, so the Rust trainer changed nothing. The pre-PR verifier found
  untrained starts with other output squashes too (Cosine, STEP, GAUSSIAN,
  BIPOLAR, StdInverse, SQRT), so ReLU is one cause, not the only one. Pinning
  the output to `IDENTITY` removes all of them.
- The fix gives the start the issue asks for: a new `pinTrainableStart` helper
  sets zero biases, every weight to 0.5 and an `IDENTITY` output. On the one
  sample (input 0.5, 0.5; target 1) the hidden activations are `tanh(0.5)` and
  the output is about 0.46.
- The hidden→output weight matters for the bias test. An earlier head used 0.1
  there, and at that start the trainer moved no hidden bias, frozen or not, so
  the `bias moved` check in `training keeps frozen neurons' biases and marks`
  could not fail. I measured it with a scratch probe (100 runs × frozen and
  unfrozen, 10 iterations): at 0.1, unfrozen hidden biases moved in 0 of 200
  neurons; at 0.5, they moved in 200 of 200, frozen hidden biases moved in 0 of
  200, and the weights and output bias trained in every run.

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
  `the unfrozen parts trained`. At the head (all weights 0.5), 0 of 64 failed
  (every run reported 5 passed, 0 failed).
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
    trainer moves no unfrozen value. At this start an unfrozen hidden bias does
    move, so the frozen-bias check in the bias test would catch a trainer that
    moved a frozen bias.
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
