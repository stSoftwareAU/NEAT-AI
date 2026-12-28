# 🏁 The evolution comparison

The runs a Rust evolution loop has to match before it replaces the TypeScript
one, with the rules set before any Rust result was seen (Issue #4493). The issue
that switches the loop over (#4506) measures the Rust side.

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

RESULTS
