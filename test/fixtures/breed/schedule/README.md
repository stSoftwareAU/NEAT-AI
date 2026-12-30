# 💞 The breeding schedule

Who bred with whom, and in which order, when the TypeScript chose the parents of
a generation (Issue #4500). `cases.json` holds 24 small generations as plain
JSON. `neat-ai/src/breeding/tests.rs` replays them through the Rust that chooses
now.

## 📌 A case

| Field        | Meaning                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `options`    | the options of evolution that decide the choice                                                          |
| `candidates` | the creatures: their hidden neurons, activation and score, or the score of an earlier run (`tagged`)     |
| `corrupt`    | on a candidate: as a father it cannot be read                                                            |
| `measured`   | so many were there when the species were measured; the others joined later. Without it, all of them were |
| `count`      | the children to be made                                                                                  |
| `places`     | the children that each species provides the mothers of. A species is named by one of its candidates      |
| `draws`      | every random number that was taken, in order                                                             |
| `expected`   | what happened                                                                                            |

`expected` has the `pairs`, the fathers that were `tried`, and how many were
`skipped` because they could not be read. A creature is named by its place in
the genus, which is the order of `candidates`.

A replay plays back `draws` and must use every one, no more and no fewer.

## 🔁 Recording again

The answers are final: the TypeScript that gave them is gone. Never edit an
`expected` to make a test pass. A new rule belongs in a test of its own beside
the replay.
