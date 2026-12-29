# Recorded training lifecycle runs

`cases.json` holds what `trainDir` did before its remaining TypeScript lifecycle
logic moved to Rust
([Issue #4489](https://github.com/stSoftwareAU/NEAT-AI/issues/4489)), for
`test/architecture/training/TrainingLifecycleParity.ts`.

## How it was recorded

- On 29 December 2026 from NEAT-AI `321286007738373c7c2cbde8d17832527e4114f2`.
- Against the real NEAT-AI-Backpropagation engine
  `038b3a25625dfc0ef08e449fd8978603469f6820` (v0.1.74).
- A throwaway script ran the real `trainDir` on each case, wrapping the FFI
  train symbol to keep the request, the response, the journal's epoch lines and
  the best trace.
- Each run used `createSeededRng(seed)` and `disableRandomSamples: true` (engine
  seed 1), with `NEAT_AI_BACKPROP_SEED` and `NEAT_AI_BACKPROP_STEP_SCALE` unset.

Change an answer here only when training is meant to behave differently, and say
why in the pull request.

## Contents

`capabilities` is the engine's capabilities string. Each case holds:

- the inputs: `creature`, `dataset`, `options`, `cost`, `seed` and `traceStore`
  (the test supplies the directory);
- `request`: what was sent to the engine, without its paths, with `creatureJson`
  parsed as `creature`;
- `response`: the engine's answer, with its work directory written as
  `<workDir>` and the trace path as `<bestTrace>`;
- `journal`, and `bestTrace` for the trace store case;
- `outcome`: what the caller got back, and the creature afterwards.

`best_epoch_is_not_last` and `mae_cost` leave `trainer` unset, so the engine
picks the mode (variational for this seed). The others ask for `ordinary`.

Synapse tags do not survive training: the engine's best creature omits them.
Creature tags, neuron tags, frozen marks and `semanticVersion` do survive.

## Running against the real engine

Set `NEAT_AI_BACKPROP_DEADLINE_NEW` to the directory holding the pinned engine.
Each case's error must then be within `1e-6` of the recorded one. Without it,
those tests are reported as ignored.
