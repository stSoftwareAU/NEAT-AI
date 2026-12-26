# Remove the TypeScript squash maths that nothing calls

## Summary

The first traced activation compiled a TypeScript function for every neuron with
`new Function()`, and nothing ever called it: the forward pass, the trace and
backpropagation all run in neat-core. That code and everything only it used are
gone.

Deleted:

- `src/neuron/NeuronActivation.ts` and the five `src/optimize/` helpers behind
  it, with `Neuron.prepare()`, `activateNeuron()`, `activateAndTraceNeuron()`
  and the `preparedNeurons` flag
- the TypeScript forward and trace bodies of `IF`, `MINIMUM` and `MAXIMUM`,
  which keep `fix`
- `simplifyBias` on `SINE`, `TAN` and `Cosine`
- the f64 inverse of `StdInverse`, and `limitRange` in
  `src/wasm/ActivationMethods.ts`
- `NewtonRaphsonConstants.ts` and `ERROR_EPSILON`, which had no user

## Kept on purpose

`unSquash`, `calculateError` and the safe-zone and range wrappers are thin calls
into neat-core. No production code calls them, but about 40 test files use them
to check the Rust maths that training runs. Removing them means moving those
tests to NEAT-AI-core first.

## Behaviour changes

- `unSquash("StdInverse", …)` runs in neat-core's f32, like every other squash.
  Nothing in production calls it.
- `prepare()` also resolved an alias squash (`RELU`) to its canonical name as a
  side effect. `Creature.activateAndTrace()` now does that itself.
- `Neuron.ts` loaded the WASM bundle only through the code deleted here.
  `CreatureValidate.ts`, which needs the bundle, now loads it itself.

## Timing

First traced activation of a 660-neuron, 108,000-synapse creature: about 101 ms
before, 33 ms after. Later ones are unchanged at about 2 ms.

## Test Plan

- `test/creature/CreatureActivation.ts` gains a test that a traced activation
  resolves an alias squash.
- `test/methods/activations/RunnerUpProximity.ts` drives its trace checks
  through `Creature.activateAndTrace()`, for `MINIMUM` as well as `MAXIMUM`.
- `test/methods/activations/UnSquashRoundTrip.ts` allows for f32 precision on
  values near 1e12.
- `test/methods/activations/TypeGuards.ts` checks every squash.
- Removed with the code they tested: `test/neuron/NeuronActivation.ts`,
  `test/architecture/NeuronTypedErrors.ts`, `test/optimize/FunctionCache.ts`,
  `test/optimize/makeSynapsesValue.ts`, `test/methods/activations/TAN.ts` and
  the case in `test/creature/WasmTraceRunnerUpProximity.ts` that compared
  neat-core with the deleted trace.
