# 🎯 Fine-tuning corpora

What the TypeScript made of the same creatures and random numbers, so the Rust
that replaced it can be checked against it (Issue #4491).

| File                | Cases | Pins                                                                     | Gate                                                                           |
| ------------------- | ----: | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `improvements.json` |   126 | the candidates of one creature beside another                            | `the_candidates_beside_one_creature_are_the_same` in `neat-ai/tests/tuning.rs` |
| `generations.json`  |    40 | who a generation's fittest creature is tuned beside, and what came of it | `a_generation_tunes_beside_the_same_creatures` in the same file                |

## 📌 A case

| Field                               | Meaning                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `draws`                             | every random number that the TypeScript took, in order. The Rust has to use all of them and no more           |
| `score`, `previousScore`            | text where JSON has no number for it                                                                          |
| `fittest`, `previous`, `population` | the creatures, with their memetic records. In `generations.json` the first of the `population` is the fittest |
| `feedback`, `back`, `count`, `step` | how to tune: feedback loops allowed, staying near the creature, how many, and the `quantumStep` option        |
| `genus`, `species`, `closest`       | by UUID, who is in the genus, in the fittest creature's species, and in the species most like it              |
| `steps`                             | each pairing: its operation, the UUID of the other creature and how many candidates there were by then        |
| `found`                             | the candidates. In `generations.json`, their UUID, `approach`, `adjusted` and the record's generation         |

## ⚠️ How they were made

The creatures are small and random, from a fixed seed. They have constants, `IF`
neurons, several outputs and records with ancestors. The random numbers that the
TypeScript took were written down as it ran, at the commit before its deletion.
So the cases can't be made again, and a wrong answer is never fixed here.

The TypeScript reported a `retry` before it knew whether any creature was worth
one. The Rust reports only one that takes place, so the gate leaves the `retry`
steps out and compares what came of them.
