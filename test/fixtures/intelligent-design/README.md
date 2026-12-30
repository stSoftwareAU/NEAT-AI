# 🧠 Intelligent Design corpora

What the TypeScript made of the same creatures and training records, so the Rust
that replaced it can be checked against it (Issue #4492).

| File           | Cases | Pins                                                                     | Gate                                                            |
| -------------- | ----: | ------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `scans.json`   |    70 | what a scan finds, the files it writes and the creature that combines it | `a_scan_finds_and_writes_the_same` in `neat-ai/tests/design.rs` |
| `changes.json` |    25 | a creature with several known squashes applied, and its score            | `known_squashes_are_applied_the_same` in the same file          |

## 📌 A case

| Field                                                               | Meaning                                                                  |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `creature`, `options`, `rows`                                       | the creature, how to score it and the training records                   |
| `target`, `alternatives`, `maxImprovements`, `epsilon`, `bestScore` | the options of the scan, where they are not the default                  |
| `seed`                                                              | of the numbers that put the neurons in order                             |
| `tested`, `attempted`, `failed`, `improved`, `errors`, `progress`   | the counts that came back                                                |
| `improvements`, `files`                                             | what was found for each neuron, and every file that was there afterwards |
| `combined`                                                          | the creature and message that came of putting all improvements together  |
| `squashes`                                                          | in `changes.json`: the squash for each neuron, by UUID                   |
| `changed`, `score`, `error`                                         | in `changes.json`: the outcome                                           |

A score that is not finite is text, because JSON has no number for it.

## ⚠️ How they were made

The creatures are small and random, from a fixed seed. They have constants, `IF`
neurons, several outputs and tags. The TypeScript ran with one worker at the
commit before its deletion. So the cases can't be made again, and a wrong answer
is never fixed here.

Scores are compared to six digits, because the Rust scores with NEAT-AI-scorer
and the TypeScript did not always.
