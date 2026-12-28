# 🧬 Breeding corpora

What the TypeScript answered when two creatures were compared and lined up for
breeding, so the Rust in NEAT-AI-core can be checked against it (Issue #4474).
The Rust has compared them since Issue #4477. The TypeScript still lines them
up.

| File                   | Pins                                                                                      | Gate                                |
| ---------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------- |
| `distance/cases.json`  | `geneticCompatibility` in `src/breed/GeneticCompatibility.ts`                             | `test/breed/RustDistanceParity.ts`  |
| `alignment/cases.json` | `createCompatibleFather` in `src/breed/Father.ts`, and `SyntheticLocationUuid.ts` with it | `test/breed/RustAlignmentParity.ts` |

## 📌 A case

| Field                         | Meaning                                                                                 |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| `name`, `notes`               | what the case is and why the answer is what it is                                       |
| `mother`, `father`            | the two creatures, as saved files name things: by UUID, never by number                 |
| `syntheticAlignmentThreshold` | alignment only                                                                          |
| `expected`                    | the number for distance, whichever parent comes first; the renamed father for alignment |

Compare `expected` exactly. The fractions are plain divisions of small whole
numbers, and alignment does no arithmetic on a weight or a bias. The order of
neurons and synapses in an aligned father is the father's own order.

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
  ancestry. The TypeScript counted it in distance and still does in alignment.
- **The live path must agree.** Father selection calls
  `createCompatibleFatherFromCreatures`, which does the same on loaded
  creatures. The gate checks that it picks the same names.

## 🔁 Recording again

The distance answers are final: the TypeScript that gave them is gone. For
alignment, write a new case by hand without `expected`, or change the TypeScript
on purpose, then:

```bash
deno run -A test/fixtures/breed/record.ts && deno fmt test/fixtures/breed
```

Read the difference before you commit it. Never edit an `expected` to make a
test pass.
