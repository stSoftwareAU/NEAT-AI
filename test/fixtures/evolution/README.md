# 🌱 Evolution fixtures

What the evolution loop does today, so the Rust one can be checked against it
(Issue #4493). `input.json` and `cases.json` hold plain JSON. No JavaScript is
needed to read them.

| Folder               | Pins                                                                | Gate                                                                    |
| -------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `first-generation/`  | one whole generation, from the seeded population to the next one    | `test/evolution/FirstGenerationReplay.ts`                               |
| `completed-results/` | how finished training, discovery and replay work joins a generation | `test/evolution/CompletedResultsReplay.ts`                              |
| `options/`           | what every option was taken to mean, and what was refused           | `neat-ai/tests/evolve_options.rs` and `test/evolution/EvolveOptions.ts` |

They were recorded at NEAT-AI `2aacbb85`. The first generation was recorded
again when fine tuning moved to Rust (Issue #4491), when the choice of parents
did (Issue #4500) and when the mutations did (Issue #4506): each now takes one
draw, for its seed. The longer runs that show whether evolution still learns as
well are in [`bench/evolution/`](../../../bench/evolution/README.md).

## 🥇 The first generation

`input.json` holds the seed, the options, the creature to start from and the
records in the order they are read. The records are made up: 48 points on a grid
of three inputs. The answer is the first output where `x × y > z / 2` and the
second everywhere else.

`threads: 1`, `trainPerGen: 0`, no time limit and no discovery leave nothing for
the clock to decide.

`expected.json` holds what happened:

| Field            | Meaning                                                                       |
| ---------------- | ----------------------------------------------------------------------------- |
| `draws`          | Every number the main random source gave, in order                            |
| `population`     | The creatures that were scored, each with its identity                        |
| `scores`         | The error and the score of each, the best first                               |
| `species`        | Each species with its numbers and its members                                 |
| `breeding`       | Each pair in the order it was handed over to breed, and the seed it went with |
| `champion`       | The creature the run answers with                                             |
| `nextPopulation` | The creatures the second generation would score                               |

- **Size is counted before the members grow.** A species is measured on the
  creatures that were scored. Fine-tuned copies of the champion join one after
  that and can become parents, so `creatures` may be longer than `size`.
- **A parent is named by identity.** It is in `population` or in
  `nextPopulation`.
- **An identity is worked out from the content**, tags aside. The same creature
  always has the same one.

### 📏 What may differ

- **A `score`, an `error` and a fitness** may be off by one part in a billion.
  Engines add up a different last digit. The same goes for the tags `score` and
  `error`, which hold their number as text.
- **Nothing else may.** Identities, weights, biases, the order of every list,
  the draws and the seeds are exact. One draw more or less sends the rest of a
  run another way.

`differences` in `test/evolution/FirstGeneration.ts` applies these rules.

### 🎲 The random source

A seeded run uses `src/utils/RandomNumberGenerator.ts`. Its 64-bit multiply
drops a carry, so its numbers are **not** those of a library's xoshiro256**.
Play back `draws`, or port that file as it is.

- **Neuron UUIDs** come from a second source of the same kind, seeded with
  `seed XOR 0x9e3779b9`, so making one takes no draw.
- **Each pair of parents** is bred with a third, seeded with the `seed` beside
  it. That number is `floor(draw × 0xffffffff) + 1`.

## 📥 Finished work

Training, discovery and replays run beside the loop and finish when they finish.
No seed decides that order, so each case in `cases.json` states it: `training`,
`discovery` and `replay` list the work in the order it finished. `expected` says
what joins the population, in order, and what is reported. It is
`{ "refused": … }` where the merge is given up.

The creatures, tags and lists are compared exactly.

## 🔁 Recording again

Only after changing on purpose what evolution does:

```bash
deno run -A test/fixtures/evolution/first-generation/record.ts
deno run -A test/fixtures/evolution/completed-results/record.ts
deno fmt test/fixtures/evolution
```

Read the difference before you commit it. Never edit an answer to make a test
pass.

## ⚙️ The options

`options/cases.json` is what the TypeScript package made of its options before
Rust took them over (Issue #4494): some 3,100 values, one at a time, and 147
sets that go together. `usual` holds every default. A case lists only what
differs from it, or the refusal.

`record.ts` wrote the file from the TypeScript parsers, which are gone. Run now,
it would write down Rust's own answers, so keep the file as it is. Where Rust
answers otherwise on purpose, `Recorded::meant` in
`neat-ai/tests/evolve_options.rs` says so.
