# 🏁 The evolution comparison

The runs a Rust evolution loop has to match before it replaces the TypeScript
one, with the rules set before any Rust result was seen (Issue #4493). The Rust
loop that #4506 switched to meets both of them.

> [!CAUTION]
> `protocol.json` and `start.json` are frozen. Results carry the checksum of the
> protocol they were run under and only compare with others of the same one.
> Changing either file means measuring everything again.

## 📋 What is run

`protocol.json` says it all in a form that a program can read:

- **Data.** The first 5,000 of the public MNIST training digits, each 28×28
  image averaged down to 7×7. The addresses and checksums of the files are
  listed, and so is the checksum of the records made from them.
- **Start.** Every run starts from the creature in `start.json`: 49 inputs, 10
  outputs and 2,494 connections.
- **Seeds.** The same ten for both sides, so the runs come in pairs.
- **Options.** Cross-entropy, a population of 20 and one thread, with no
  training and no discovery.

| Cohort             | Each run stops after | What counts                        |
| ------------------ | -------------------- | ---------------------------------- |
| `fixedGenerations` | 100 generations      | the final score                    |
| `equalTime`        | 45 minutes           | how much the score rose in an hour |

## ⚖️ The rule

For each cohort, **the median of the Rust runs must be at least the median of
the TypeScript runs.** There is no tolerance.

- **No run is left out.** One that crashes, stops early or writes no result is
  recorded as failed with the end of its log. A cohort with a failed run does
  not pass, whichever side it is on.
- **A seed that got worse is listed** and has to be explained in the pull
  request. It does not fail the cohort by itself, because two engines that draw
  their random numbers in another order take another path from the same seed.
- **Time is only compared on one machine.** `equalTime` results from another
  machine, or run a different number at a time, are refused. Measure the
  TypeScript again beside the Rust. `fixedGenerations` does not depend on speed,
  so the results here are the baseline anywhere.

## ▶️ Running it

Only Python 3.9 or later is needed, besides the program that is measured.

```bash
python3 bench/evolution/cohort.py prepare /tmp/digits

python3 bench/evolution/cohort.py run fixedGenerations \
  --data /tmp/digits --out rust-fixed-generations.json \
  --revision "NEAT-AI <commit>" --jobs 2 \
  -- target/release/<program>

python3 bench/evolution/cohort.py compare \
  bench/evolution/results/typescript-fixed-generations.json \
  rust-fixed-generations.json
```

What follows `--` is any program that takes the flags of
[`bench/score_per_hour_harness.ts`](../score_per_hour_harness.ts) and writes the
same JSON to `--out`. It needs no JavaScript engine. For the TypeScript itself
that is `deno run --allow-all bench/score_per_hour_harness.ts`.

`--jobs` is how many run at a time. Each gets a processor core to itself.

## 📈 The TypeScript baseline

Each cohort is ten seeds, and none of the runs failed. The files in
[`results/`](results) have every run.

| Median (quartiles) | `fixedGenerations`        | `equalTime`                  |
| ------------------ | ------------------------- | ---------------------------- |
| Final score        | 0.6487 (0.6258 to 0.6628) | 0.8545 (0.8471 to 0.8827)    |
| Score per hour     | 14.17 (12.77 to 14.68)    | 0.72 (0.71 to 0.75)          |
| Generations        | 100 (100 to 100)          | 3,052 (2,986 to 3,073)       |
| Time               | 84 s (83 s to 87 s)       | 2,700 s (2,700 s to 2,701 s) |
| Peak memory (MiB)  | 595 (575 to 603)          | 689 (654 to 705)             |

They were run two at a time on a 4-core Intel Xeon at 2.30GHz, on the TypeScript
of commit `2aacbb85`. Each run's curve has the points where the best score had
risen by 0.001 since the point before, and the last rise.

## 🦀 The Rust runs

The median of the Rust runs is higher in both cohorts, and none of them failed.

| Median (quartiles) | `fixedGenerations`        | `equalTime`, TypeScript      | `equalTime`, Rust            |
| ------------------ | ------------------------- | ---------------------------- | ---------------------------- |
| Final score        | 0.6518 (0.6404 to 0.6572) | 0.8452 (0.8352 to 0.8727)    | 0.9039 (0.8977 to 0.9078)    |
| Score per hour     | 37.81 (36.50 to 38.82)    | 0.71 (0.69 to 0.74)          | 0.78 (0.77 to 0.78)          |
| Generations        | 100 (100 to 100)          | 2,541 (2,461 to 2,618)       | 6,856 (6,568 to 7,147)       |
| Time               | 31 s (31 s to 32 s)       | 2,700 s (2,700 s to 2,701 s) | 2,700 s (2,700 s to 2,700 s) |
| Peak memory (MiB)  | 161 (161 to 163)          | 683 (661 to 689)             | 173 (168 to 176)             |

They were run two at a time on a 4-core Intel Xeon at 2.10GHz. How far a run
gets in 45 minutes depends on the machine, so the TypeScript of commit
`2aacbb85` was run again beside the Rust, each side on two cores. The final
scores of `fixedGenerations` do not depend on it, and compare with the baseline
above.

- **`fixedGenerations`:** 5 of the ten seeds got further than in TypeScript, and
  5 less far.
- **`equalTime`:** all ten got further.
