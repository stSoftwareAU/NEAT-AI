# 🧠 Memetic records

What the TypeScript did with memetic records at 9.1.148, before NEAT-AI-core did
it (Issue #4490). The gate is `test/blackbox/RustMemeticParity.ts`. These are
some of the cases that core's own tests replay, from
`neat-core/tests/fixtures/memetic`.

| File            | One case holds                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restored.json` | A `creature`, its `score` and its `record`, and the creature that `restoreSource` gave. No `restored` is no answer                                |
| `history.json`  | A `record`, how each of its `biases` and `weights` has been heading, and the `ancestry` that fine-tuning gave the next generation of the creature |

- A name that is only digits is a neuron the creature does not have. The records
  in `history.json` name no real neurons, because the calculation never looks at
  them.
- The order of the rows in `weights` says nothing.

Do not edit a case to make the gate pass.
