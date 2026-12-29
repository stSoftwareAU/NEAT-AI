# 🎲 Parent choice corpus

Which parent the TypeScript chose, given scores, distances and random draws, so
the Rust in NEAT-AI-core can be checked against it (Issue #4476). The Rust has
chosen since Issue #4480. The gate is `test/breed/RustParentChoiceParity.ts`.

`cases.json` holds a list of cases for each function:

| Key                      | Function                                    | Inputs                                                         | `expected`             |
| ------------------------ | ------------------------------------------- | -------------------------------------------------------------- | ---------------------- |
| `power`                  | `FitnessRanking.selectPower`                | `scores`, `power`, `draws`                                     | position chosen        |
| `fitnessProportionate`   | `FitnessRanking.selectFitnessProportionate` | `scores`, `draws`                                              | position chosen        |
| `tournament`             | `FitnessRanking.selectTournament`           | `scores`, `size`, `probability`, `draws`                       | position chosen        |
| `tournamentSize`         | `calculateAdaptiveTournamentSize`           | `population`, `minSize`, `sqrtExponent`, `capFraction`         | the size               |
| `fitnessSharing`         | `buildAdjustedFitnessMap`                   | `scores`, `species`                                            | a number per candidate |
| `groupRelativeAdvantage` | `buildGroupRelativeAdvantageMap`            | `scores`, `species`, `minCohortSize`, `eps`, `clip`, `shaping` | a number per candidate |
| `softGate`               | `softCompatibilityGate`                     | `compatibilities`, `power`, `maxDraws`, `draws`                | position chosen        |
| `mostDiverse`            | `selectMostDiverseFather`                   | `compatibilities`                                              | position chosen        |

## 📌 Reading a case

- **A position** counts from zero in `scores` or `compatibilities` as the case
  lists them, not in the ranking.
- **`draws`** are the answers of the random source, in order. A port has to use
  exactly these: one more or one fewer is a failure.
- **`species`** names the species of each candidate.
- **`null`** is no score, no species or no answer. A candidate without an answer
  is ranked by its own score.
- **A setting that is left out** has its default: `minCohortSize` 4, `eps` 1e-8,
  `clip` 10, `shaping` `zscore`, `minSize` 3, `sqrtExponent` 0.5 and
  `capFraction` 0.1. A `clip` of zero is no limit.

Compare `expected` exactly. The arithmetic is addition, multiplication, division
and square root, which every engine rounds the same way. Raising to a power is
not, so no draw sits on a boundary that depends on how a power is rounded.

## ⚠️ What is not here

- **Which candidates there are.** Choosing the species to draw from stays with
  the evolution loop.
- **How a distance is measured.** The cases carry the number. The test builds
  creatures that share enough neurons to have it.
- **A power of zero or less.** The TypeScript could choose nobody. The Rust
  takes the last candidate. The configuration refuses such a power.

## 🔁 Recording again

The answers are final: the TypeScript that gave them is gone. Never edit an
`expected` to make a test pass. A new rule belongs in NEAT-AI-core's own tests.
