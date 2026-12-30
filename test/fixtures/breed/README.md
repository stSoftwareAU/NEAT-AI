# 🧬 Breeding corpora

What the TypeScript answered when a father was lined up with a mother, so the
Rust in NEAT-AI-core can be checked against it (Issue #4474). The Rust has done
it since Issue #4478.

Two folders have their own page: [crossover](crossover/README.md) and
[schedule](schedule/README.md). How alike two parents are, and the choice of one
parent, were recorded here too. Those cases are now in NEAT-AI-core, as
`genetic_distance.json` and `parent_choice.json` in `neat-core/tests/golden`.

| File                   | Pins                                                           | Gate                                |
| ---------------------- | -------------------------------------------------------------- | ----------------------------------- |
| `alignment/cases.json` | `createCompatibleFatherFromCreatures` in `src/breed/Father.ts` | `test/breed/RustAlignmentParity.ts` |

## 📌 A case

| Field                         | Meaning                                                                 |
| ----------------------------- | ----------------------------------------------------------------------- |
| `name`, `notes`               | what the case is and why the answer is what it is                       |
| `mother`, `father`            | the two creatures, as saved files name things: by UUID, never by number |
| `syntheticAlignmentThreshold` | how alike two neurons without a shared UUID must be                     |
| `expected`                    | the renamed father                                                      |

Compare `expected` exactly. Alignment does no arithmetic on a weight or a bias.
The order of neurons and synapses in an aligned father is the father's own
order.

## ⚠️ What a port has to know

- **Names in the corpus are real UUIDs as far as the code can tell.** They are
  short so a case can be read.
- **A location name never leaves.** The code builds names for places in the
  network to match neurons with. None of them is in an `expected` father.
- **The last tie-break is not recorded.** When two neurons share a place, the
  strongest incoming weight and the name of its source, the TypeScript orders
  them by a hash of their UUIDs. No case here turns on that.
- **Files older than UUIDs are left out.** Core names their neurons
  `legacy-neuron-at-N`, and a match on such a name must not count as shared
  ancestry. The TypeScript counted it.

## 🔁 Recording again

The answers are final: the TypeScript that gave them is gone. Never edit an
`expected` to make a test pass. A new rule belongs in NEAT-AI-core's own tests.
