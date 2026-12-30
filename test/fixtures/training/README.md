# Recorded training lifecycle runs

`cases.json` holds what `trainDir` did before its remaining TypeScript lifecycle
logic moved to Rust
([Issue #4489](https://github.com/stSoftwareAU/NEAT-AI/issues/4489)). The cases
serve three tests:

- `test/architecture/training/TrainingLifecycleParity.ts`, through `trainDir`;
- `neat-ai/tests/training_run.rs`, the run inside `libneat_ai`: it trains each
  creature on its own data;
- `neat-ai/tests/training_lifecycle.rs`, the Rust policy alone: the request
  asked for, the reading of the answer, the older engine's journal and the way
  back of synapse tags. Older packages still use these. It trains nothing.

## How it was recorded

- On 29 December 2026 from NEAT-AI `321286007738373c7c2cbde8d17832527e4114f2`.
- Against the real NEAT-AI-Backpropagation engine
  `038b3a25625dfc0ef08e449fd8978603469f6820` (v0.1.74).
- A throwaway script ran the real `trainDir` on each case, wrapping the FFI
  train symbol to keep the request, the response, the journal's epoch lines and
  the best trace.
- Each run used `createSeededRng(seed)`, with `NEAT_AI_BACKPROP_SEED` and
  `NEAT_AI_BACKPROP_STEP_SCALE` unset. Every run but `seeded_random_draws` also
  used `disableRandomSamples: true` (engine seed 1).

Change an answer here only when training is meant to behave differently, and say
why in the pull request.

## Contents

`capabilities` is the engine's capabilities string. Each case holds:

- the inputs: `creature`, `dataset`, `options`, `cost`, `seed`, `traceStore`
  (the test supplies the directory) and `partition` (records per `.bin` file);
- `request`: what was sent to the engine, without its paths, with `creatureJson`
  parsed as `creature`;
- `response`: the engine's answer, with its work directory written as
  `<workDir>` and the trace path as `<bestTrace>`;
- `journal`, and `bestTrace` for the two trace store cases (`trace_store` and
  `worst_epoch_last_keeps_everything`);
- `outcome`: what the caller got back, and the creature afterwards.

`best_epoch_is_not_last`, `worst_epoch_last_keeps_everything` and `mae_cost`
leave `trainer` unset, so the engine picks the mode (variational for seed 1).
The others ask for `ordinary`.

`seeded_random_draws` leaves `disableRandomSamples`, `learningRate` and
`learningRateStrategy` unset over three data files. The file shuffle draws from
the seeded RNG before the strategy is drawn, so the recorded request holds only
if those draws are still made. `RustTrainDirRun.ts` counts them. Its engine seed
was a random draw that was not kept, so `request` has no `seed`, and nothing
trains it again to its recorded outcome. `training_run.rs` uses its data to show
that one seed gives one result.

## Synapse tags were added by hand

These outcomes were recorded **without** the synapse tags and then edited to
hold them. The engine's best creature omits synapse tags, and the recorded code
lost them: `src/reconstruct/CRISPR.ts` then forgot that a creature had already
been processed. Issue #4489 requires metadata to survive, so training now puts
them back. In `frozen_parts_and_metadata` and
`worst_epoch_last_keeps_everything`, each surviving synapse in
`outcome.creature` and `outcome.trace` carries the input's tags. Neither has a
`compact` copy. `response` and `bestTrace` are as the engine wrote them.

## How close a run must be

Each case's error must be within `1e-6` of the recorded one, and the trained
creature and trace must have the same neurons and synapses with every bias and
weight within `1e-5`. `seeded_random_draws` is left out, because its engine seed
is not known.
