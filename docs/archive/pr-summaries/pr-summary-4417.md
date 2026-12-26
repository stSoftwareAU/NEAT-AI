# Record discovery's errors in neat-core

## Summary

For each sample, discovery attributes the output error back to every neuron it
reaches. That walk was TypeScript and recursed once per path, so its cost grew
with the number of paths and not of neurons. It now runs in neat-core
(`ErrorRecorder`,
[core PR #1083](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1083)).

`src/wasm/WasmErrorRecorder.ts` packs the creature once, passes each sample's
activations and targets, and names the neurons it gets back. Discovery's sample
loop holds one recorder; `Creature.record()` builds one for its single sample.

Deleted, because nothing calls them any more:

- `Neuron.record()` and the `record()` of `IF`, `MINIMUM` and `MAXIMUM`
- `src/neuron/NeuronRecord.ts`, `src/neuron/AggregateRecord.ts`,
  `src/propagate/RecordElasticity.ts`
- `safeZoneAdjustment` on 31 activation classes, and the shared helper
- `toValue` and `limitValue` in `src/propagate/BackPropagation.ts`
- the `EXCESSIVE_ERRORS` reason, whose limit guarded the recursion

## Behaviour changes

- The saturation score is computed in f32, as training already does. The
  TypeScript recorder used f64.
- `Creature.record()` on a creature with no traced activation throws a
  `TopologyError`. It used to record values computed from `undefined`.
- Discovery still drops a creature whose _activation_ fails. A failure to record
  one that did activate is now an error.

## Parity

21,000 random creatures over three seeds, 163,546 records, every squash and
aggregate. With both sides using core's f32 saturation score, every record is
bit-identical. Against the TypeScript exactly as it was, 99.6% are bit-identical
and nearly all the rest differ by less than 1e-6; in about ten creatures a score
on a threshold tips an error between present and absent. Core keeps 115 of the
captured cases as a golden test.

## Timing

Milliseconds per record on the 13,284-neuron bench creatures:

| Creature      | TypeScript     | neat-core |
| ------------- | -------------- | --------- |
| Mostly `TANH` | 106 to 125     | 9 to 13   |
| Many `IF`     | never finished | 12.8      |

## Test Plan

- Added `test/wasm/WasmErrorRecorder.ts`: naming, one recorder reused over
  samples, and a refused sample.
- `test/wasm/WasmSafeZoneAdjustment.ts` replaces the three
  `WasmSafeZoneAdjustment*` files, which compared core with the TypeScript now
  deleted. It uses values captured from that TypeScript.
- `test/methods/activations/UnSquashRoundTrip.ts` replaces
  `test/propagate/ToValue.ts`; same round trips, without the deleted wrapper.
- Removed with the code they tested: `test/propagate/RecordElasticity.ts`,
  `test/propagate/SafeZoneAllSquash.ts`,
  `test/methods/activations/SafeZoneAdjustment.ts`,
  `test/methods/activations/SharedSafeZoneAdjustment.ts` and
  `test/creature/CreatureTrainingTypedErrors.ts`.
- `test/ErrorGuidedStructuralEvolution/DiscoverRecordErrors.ts` recorded without
  tracing, so it checked only that some number came back. It now traces and
  checks the error.
- Every other recording and discovery test is unchanged and passes.
