# Native cohort scorer: audit and benchmark (Issue #4222)

NEAT-AI-scorer's `--cohort` (NEAT-AI-scorer#683) builds one union network of
what a directory's creatures share and activates it once per record. This
records whether NEAT-AI uses it and what it is worth on NEAT-AI-shaped
populations.

## Audit: where NEAT-AI calls the native scorer

| path                                         | entry point (file:line)                                                                                                                                                                                                    | scorer invocation                                                                                  | cohort used?                                         |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Generation scoring                           | `src/architecture/Fitness.ts:477` → `src/score/BatchRustScorerBridge.ts:185-193`                                                                                                                                           | `[--cost X] [--race-stdio] <dir> <data>`, one invocation per call (`BatchRustScorerBridge.ts:257`) | No                                                   |
| Per-creature remainder on workers            | `src/multithreading/workers/WorkerProcessor.ts:479` → `src/Creature.ts:1231` → `src/creature/CreatureActivation.ts:503` → `src/score/RustScorerBridge.ts:348-350`                                                          | `[--cost X] <creature-file> <data>`                                                                | Not applicable: needs a directory                    |
| Discovery candidates and replay              | `src/discovery/DiscoveryRunnerEvaluation.ts:60` (`evaluateDiscoveryTasks`), `src/discovery/ReplayHelpers.ts:50` (`evaluateAll`): `worker.evaluate` per task, then the worker path above                                    | As above                                                                                           | No: candidates never reach the scorer as a directory |
| Intelligent Design and `Creature.scoreDir()` | `src/creature/CreatureTraining.ts:2315` (in `scoreDir`, :2308); callers `src/intelligentDesign/ImproveSquash.ts:795`, `src/intelligentDesign/TacitKnowledge.ts:291`, `src/intelligentDesign/workers/WorkerProcessor.ts:55` | As above (single creature)                                                                         | No                                                   |

```mermaid
flowchart TD
    F["Generation scoring<br/>Fitness.ts:477"] --> BR["BatchRustScorerBridge.ts:185-193"]
    BR --> DM["directory mode (no --cohort)"]
    DS["Discovery and replay<br/>worker.evaluate per task"] --> W["WorkerProcessor.ts:479"]
    W --> CA["CreatureActivation.ts:503"]
    ID["Intelligent Design and scoreDir<br/>CreatureTraining.ts:2315"] --> CA
    CA --> SF["single-file mode (no --cohort)"]
```

## Method

- Bench: `bench/RustScorerCohort.ts`. Scorer: NEAT-AI-scorer at commit
  `c6af5d9037cdc423bace4a3471f75c7e5a8f0290`, release build with rustc 1.99.1.
- Host: x86_64 Linux container, 9 logical CPUs, 15 GiB RAM, no GPU. Both modes
  run with `NEAT_SCORER_GPU=off`, so both use the CPU backend. The host is
  shared, so timings are indicative only.
- Cost MSE, no sampling. Both modes read the same corpus and the same creature
  files. Each shape has 64 creatures except the `many-` shapes, which have 512;
  each mode runs 3 repeats with the order alternating.
- Solo reference: every creature is also scored alone in single-file mode
  (`rust_scorer --cost MSE <creature-file> <data>`), the path the worker uses
  (`src/score/RustScorerBridge.ts:348-350`). It is the parity reference.
- Setup: each mode also runs 3 times on a one-record corpus. That median covers
  process start, creature parsing and, in cohort mode, the union build, without
  the per-record pass.
- Equal wall budget: after the repeats, each mode gets the same wall budget on
  the same cohort: 10 s per mode at 8,192 records and 20 s per mode at 65,536.
  The mode that has used less of its budget always runs next, so the two modes
  interleave and share the host's noise. A run that crosses the budget still
  counts, and every rate divides by that mode's actual elapsed time.
- Confirmed improvements: the first creature written is the incumbent. In the
  near-clone, mixed and recurrent shapes it is the original parent. A confirmed
  improvement is any other creature whose full-corpus error is strictly below
  the incumbent's. There is no sampling, so the score is the ordinary
  full-corpus confirmation. Each mode's count comes from its own output.
  Confirmed improvements per hour = improvements per cohort × that mode's
  equal-budget runs per hour. In the diverse shapes the "incumbent" is just the
  first random creature, so those counts are only a throughput proxy.
- Synthetic public fixtures only: 32 inputs, 2 outputs, two dense hidden layers.
  Width 48 gives 130 neurons and 3,936 synapses per creature; width 256 gives
  546 neurons and 74,240 synapses (`neuronsPerCreature` and
  `synapsesPerCreature` in the JSONL). The recurrent shape adds one self-loop
  (3,937 synapses). Production scale (`production-*`) is the size AGENTS.md
  gives for a production creature (about 1,500 neurons and 20,000 synapses):
  1,464 hidden neurons in four layers of 366, each fed by 13 neurons of the
  layer before, and both outputs fed by every neuron of the last layer, giving
  1,498 neurons and 19,764 synapses.
- Shapes:
  - `near-clone`: one incumbent plus variants that each move one random synapse
    weight. Models local mutation and Discovery candidates.
  - `diverse`: the same topology from different seeds, so every weight differs.
    Models an unrelated population.
  - `mixed`: half near-clones, half diverse. Models a bred population.
  - `recurrent`: the near-clone set, each creature with a self-loop on the first
    hidden neuron and forward-only off.
  - `large-near-clone` and `large-diverse`: the near-clone and diverse shapes at
    width 256.
  - `many-near-clone` and `many-diverse`: the near-clone and diverse shapes with
    512 creatures (width 48): a larger cohort.
  - `production-near-clone` and `production-diverse`: the near-clone and diverse
    shapes at production scale.

## Results

### Median wall time, 8,192 records

| shape                 | activations per record, cohort vs directory | directory median ms | cohort median ms | cohort / directory | setup ms, directory / cohort | status                |
| --------------------- | ------------------------------------------- | ------------------- | ---------------- | ------------------ | ---------------------------- | --------------------- |
| near-clone            | 1,869 vs 6,272 (0.30×)                      | 91                  | 87               | 0.96               | 71 / 75                      | hosted                |
| diverse               | 6,272 vs 6,272 (1.00×)                      | 90                  | 103              | 1.15               | 70 / 77                      | hosted                |
| mixed                 | 4,093 vs 6,272 (0.65×)                      | 87                  | 94               | 1.08               | 71 / 78                      | hosted                |
| recurrent             | not reported (fallback)                     | 208                 | 277              | 1.33               | 70 / 132                     | fallback to directory |
| large-near-clone      | 2,751 vs 32,896 (0.08×)                     | 1,699               | 1,557            | 0.92               | 1,481 / 1,531                | hosted                |
| large-diverse         | 32,896 vs 32,896 (1.00×)                    | 1,689               | 1,824            | 1.08               | 1,489 / 1,608                | hosted                |
| many-near-clone       | 11,407 vs 50,176 (0.23×)                    | 813                 | 780              | 0.96               | 614 / 687                    | hosted                |
| many-diverse          | 50,176 vs 50,176 (1.00×)                    | 707                 | 774              | 1.09               | 585 / 640                    | hosted                |
| production-near-clone | 4,131 vs 93,824 (0.04×)                     | 669                 | 482              | 0.72               | 417 / 443                    | hosted                |
| production-diverse    | not reported (union cap)                    | 605                 | 1,071            | 1.77               | 425 / 876                    | fallback to directory |

### Median wall time, 65,536 records

| shape                 | activations per record, cohort vs directory | directory median ms | cohort median ms | cohort / directory | setup ms, directory / cohort | status                |
| --------------------- | ------------------------------------------- | ------------------- | ---------------- | ------------------ | ---------------------------- | --------------------- |
| near-clone            | 1,869 vs 6,272 (0.30×)                      | 261                 | 178              | 0.68               | 73 / 77                      | hosted                |
| diverse               | 6,272 vs 6,272 (1.00×)                      | 210                 | 276              | 1.32               | 71 / 79                      | hosted                |
| mixed                 | 4,093 vs 6,272 (0.65×)                      | 217                 | 217              | 1.00               | 72 / 77                      | hosted                |
| recurrent             | not reported (fallback)                     | 967                 | 1,038            | 1.07               | 71 / 136                     | fallback to directory |
| large-near-clone      | 2,751 vs 32,896 (0.08×)                     | 3,342               | 1,932            | 0.58               | 1,633 / 1,706                | hosted                |
| large-diverse         | 32,896 vs 32,896 (1.00×)                    | 3,649               | 3,989            | 1.09               | 1,571 / 1,763                | hosted                |
| many-near-clone       | 11,407 vs 50,176 (0.23×)                    | 1,471               | 909              | 0.62               | 575 / 610                    | hosted                |
| many-diverse          | 50,176 vs 50,176 (1.00×)                    | 2,335               | 2,600            | 1.11               | 589 / 667                    | hosted                |
| production-near-clone | 4,131 vs 93,824 (0.04×)                     | 1,861               | 606              | 0.33               | 437 / 464                    | hosted                |
| production-diverse    | not reported (union cap)                    | 1,401               | 1,788            | 1.28               | 414 / 827                    | fallback to directory |

### Equal wall budget and confirmed improvements per hour

Runs are completed scorings of the shape's whole cohort inside each mode's
budget. Improvements per cohort are the same in both modes in every row.

| records | shape                 | runs dir / cohort | improvements per cohort | confirmed improvements per hour, directory | confirmed improvements per hour, cohort | cohort / directory |
| ------- | --------------------- | ----------------- | ----------------------: | -----------------------------------------: | --------------------------------------: | -----------------: |
| 8,192   | near-clone            | 114 / 120         |                      40 |                                  1,638,821 |                               1,719,722 |              1.05× |
| 8,192   | diverse               | 111 / 95          |                      50 |                                  1,992,032 |                               1,700,570 |              0.85× |
| 8,192   | mixed                 | 112 / 105         |                      22 |                                    886,914 |                                 831,153 |              0.94× |
| 8,192   | recurrent             | 48 / 36           |                      40 |                                    676,818 |                                 509,719 |              0.75× |
| 8,192   | large-near-clone      | 6 / 7             |                      40 |                                     81,676 |                                  89,600 |              1.10× |
| 8,192   | large-diverse         | 4 / 4             |                      56 |                                     77,880 |                                  77,322 |              0.99× |
| 8,192   | many-near-clone       | 14 / 15           |                     259 |                                  1,221,920 |                               1,342,372 |              1.10× |
| 8,192   | many-diverse          | 13 / 12           |                     404 |                                  1,762,216 |                               1,613,656 |              0.92× |
| 8,192   | production-near-clone | 17 / 22           |                      37 |                                    221,931 |                                 281,250 |              1.27× |
| 8,192   | production-diverse    | 16 / 9            |                      62 |                                    339,817 |                                 198,926 |              0.59× |
| 65,536  | near-clone            | 85 / 126          |                      40 |                                    607,604 |                                 901,928 |              1.48× |
| 65,536  | diverse               | 93 / 78           |                      50 |                                    831,644 |                                 695,398 |              0.84× |
| 65,536  | mixed                 | 86 / 88           |                      22 |                                    337,690 |                                 348,304 |              1.03× |
| 65,536  | recurrent             | 21 / 20           |                      40 |                                    144,985 |                                 139,499 |              0.96× |
| 65,536  | large-near-clone      | 6 / 10            |                      42 |                                     44,138 |                                  72,060 |              1.63× |
| 65,536  | large-diverse         | 6 / 6             |                      54 |                                     57,529 |                                  52,642 |              0.92× |
| 65,536  | many-near-clone       | 10 / 16           |                     257 |                                    430,494 |                                 712,997 |              1.66× |
| 65,536  | many-diverse          | 8 / 7             |                     404 |                                    545,658 |                                 480,900 |              0.88× |
| 65,536  | production-near-clone | 12 / 34           |                      37 |                                     78,597 |                                 221,528 |              2.82× |
| 65,536  | production-diverse    | 14 / 11           |                      62 |                                    147,508 |                                 113,444 |              0.77× |

- The per-hour figures are rates on one synthetic cohort that is re-scored, not
  counts from a live evolution run. Absolute numbers depend on how many random
  one-weight moves happen to beat the incumbent. The ratio is the comparable
  figure: within an equal wall budget it is the throughput ratio, because cohort
  mode never changes which creatures improve.
- The large shapes complete 4–10 runs per budget, so their ratios carry about
  one run of rounding (roughly ±10–25%).

### Findings

- Near-clone cohorts gain once the per-record pass outweighs loading, and gain
  more as creatures grow. At 65,536 records the median wall time is 0.68× (width
  48), 0.58× (width 256) and 0.33× (production scale), giving 1.48×, 1.63× and
  2.82× the confirmed improvements per hour. 512 near-clones give 0.62× and
  1.66×.
- At 8,192 records the dense near-clone shapes save at most 8% (0.92–0.96×),
  because setup is most of the run: production-scale directory setup is 417 ms
  of a 669 ms run. Production-scale near-clones still gain: 0.72× wall time,
  1.27× improvements per hour.
- Mixed is 1.00× wall time (1.03× improvements per hour) at 65,536 records and
  1.08× (0.94×) at 8,192.
- Diverse cohorts are 8–32% slower and give 0.84–0.99× improvements per hour:
  the union bookkeeping costs something even when nothing is shared. The spread
  (1.15× vs 1.32× for width-48 diverse) is partly host noise.
- Both fallbacks cost: recurrent 1.33× / 1.07× wall (0.75× / 0.96×),
  production-diverse 1.77× / 1.28× wall (0.59× / 0.77×), at 8,192 / 65,536
  records.
- Dense layers make one changed weight dirty the whole downstream layer, so a
  near-clone cohort pays about 0.30× the directory activations at width 48, not
  1/64. The sparse production topology confines the change, so a
  production-scale near-clone cohort pays 0.04× the directory activations.

## Parity

- Every shape has the same key set and the same ranking by error in both modes
  and in the solo reference (`orderIdentical` and `soloOrderIdenticalToCohort`
  true in all 20 rows).
- Both modes count the same confirmed improvements per cohort in all 20 rows, so
  cohort mode changes throughput, not selection.
- Against the solo reference, directory mode is bit-identical in every
  forward-only shape at both corpus sizes (`directoryVsSoloMaxAbsErrorDiff` 0).
  Hosted cohort runs differ from solo by at most 7.2e-16 in `error`
  (`cohortVsSoloMaxAbsErrorDiff`, large-near-clone at 65,536 records).
  NEAT-AI-scorer#683 states cohort results are bit-identical to scoring each
  creature alone; on these corpora that does not hold at the last bit. (A
  64-record smoke run, not committed, showed the reverse: cohort matched solo
  and directory did not.)
- The recurrent shape differs from solo in both modes by up to 1.6e-15 (8,192
  records) and 3.9e-15 (65,536), because the fallback runs the directory path.
  The ranking is still identical.
- The fallback shapes (recurrent, production-diverse) are bit-identical between
  the two modes (`maxAbsErrorDiff` 0).

## Fallback, setup and I/O cost

- Recurrent cohort: the scorer writes one stderr line,
  `[cohort] fallback to directory mode: creature '…' is recurrent (forwardOnly=false)`.
  Results are unchanged, but the cohort run takes 1.33× the directory wall time
  at 8,192 records (277 vs 208 ms) and 1.07× at 65,536 (1,038 vs 967 ms). It
  gives 0.75× and 0.96× the confirmed improvements per hour within an equal
  budget, and setup is 132 vs 70 ms and 136 vs 71 ms. The creatures are loaded
  for the union attempt and again for the directory path. That is scorer-side
  behaviour, not visible in this repository.
- Union cap: production-diverse (64 creatures × 1,498 neurons, nothing shared)
  prints
  `[cohort] fallback to directory mode: union network would hold 65537 nodes (limit 65536)`.
  Results are unchanged; setup doubles (876 vs 425 ms, 827 vs 414 ms) because
  the creatures are parsed twice, and the run takes 1.77× and 1.28× the
  directory wall time (0.59× and 0.77× improvements per hour).
- Setup: in hosted shapes cohort setup is 3–13% above directory setup (the union
  build), e.g. 443 vs 417 ms for production-near-clone at 8,192 records. Setup
  grows with creature size and count, not corpus size: about 71 ms for 64
  width-48 creatures, about 575–614 ms of directory setup for 512 width-48
  creatures, about 1.5–1.6 s of directory setup for 64 width-256 creatures and
  about 420 ms for 64 production-scale creatures.
- Creature-file writes (`writeMs`, outside the timed runs): 65–78 ms per 64
  width-48 creatures, 493–659 ms per 512 width-48 creatures, 1,040–1,196 ms per
  64 width-256 creatures and 319–359 ms per 64 production-scale creatures.
- Solo: scoring each creature alone costs one process per creature (`soloMs`):
  for production-scale, 950 ms for 64 creatures at 8,192 records against a 669
  ms directory run.
- Costs other than MSE/RMSE and HYPOT/HYPOTv2/MEAN squashes are not exercised.
  `--cohort` is rejected with `--race-stdio` and `--gpu on`, and it runs on the
  CPU. These are scorer-side claims this document does not check.

## Backend routing

- NEAT-AI-scorer `c6af5d9`: the single-creature path
  (`rust_scorer <creature-file> <data>`) stays on the CPU under every `--gpu`
  mode and `NEAT_SCORER_GPU` value (`rust_scorer/src/cli.rs:397-400`,
  `:497-498`). The bench's solo reference is therefore always CPU.
- NEAT-AI-scorer `c6af5d9`: `--race-stdio` directory runs always run on the CPU,
  resolved before any GPU routing (`rust_scorer/src/cli.rs:471-476`). NEAT-AI
  passes `--race-stdio` when racing
  (`src/score/BatchRustScorerBridge.ts:191-192`), so a racing generation run is
  CPU on every host.
- NEAT-AI-scorer `c6af5d9`: in GPU directory routing, creatures of at most 256
  neurons use the private-array kernel. Larger creatures use the
  `forward_mse_scratch` kernel, which has no compile-time neuron cap
  (`rust_scorer/src/gpu/forward_mse_batched.rs:46-54`). So `--gpu on` can host
  the width-256 and production-scale shapes on the GPU too.
- NEAT-AI-scorer `c6af5d9`: under `--gpu auto` (the scorer default; NEAT-AI
  passes no `--gpu` flag), a non-racing directory goes to the GPU only when
  every creature fits the private kernel or the pool is shallow scratch (at most
  256 non-input neurons). Mixed and deep scratch pools stay on the CPU with a
  stderr note (`rust_scorer/src/gpu/mod.rs:287-306`,
  `rust_scorer/src/cli/gpu_plan.rs:165-198`).
- Of the bench's shapes, only the width-48 ones (130 neurons) would go to the
  GPU under `auto`. Width 256 (546 neurons, 514 non-input) and production scale
  (1,498 neurons, 1,466 non-input) stay on the CPU, so for them the CPU
  comparison already is the backend `auto` picks on a GPU host. The scorer's own
  docs cite a shallow production shape (2,461 inputs, 19 hidden) that `auto`
  sends to the GPU (`rust_scorer/src/gpu/forward_mse_batched.rs:56-66`); the
  bench does not model it.

## Decision

NEAT-AI does not forward `--cohort`. Production scoring is unchanged.

- (a) Only near-clone cohorts gain clearly, and most at production scale (2.82×
  confirmed improvements per hour at 65,536 records). Generation populations are
  bred and mixed: 0.94–1.03× improvements per hour. Diverse populations give
  0.84–0.99×, and at production scale they exceed the union cap and fall back at
  0.59–0.77×. The gain is not proven for ordinary evolution.
- (b) No cheap selector exists. The scorer's preflight refuses only cohorts it
  cannot host; it does not decline a hostable cohort that shares little. The
  issue rules out an extra scoring scan or TypeScript-side grouping to choose a
  mode.
- (c) Forwarding the flag would forfeit racing (`--race-stdio`, which `--cohort`
  is rejected with). Racing runs are CPU anyway, so that costs no GPU path. The
  GPU path forfeited is only that of non-racing directory runs of private-kernel
  or shallow pools (see Backend routing). `--cohort` runs on the CPU, and
  NEAT-AI passes no `--gpu` flag, so it relies on the scorer's default.
- (d) Both fallbacks measured here (recurrent, union cap) parse the creatures
  twice.

Discovery candidate sets are the near-clone case where the cohort pays. But
Discovery scores candidates one `worker.evaluate` call at a time
(`src/discovery/DiscoveryRunnerEvaluation.ts:60`,
`src/discovery/ReplayHelpers.ts:50`), so there is no native directory call to
put the flag on. NEAT-AI-Discovery#2593 (error-guided harmful synapse and
hidden-neuron removal) is closed and does not touch scorer routing. This bench
drives #683's existing route and adds no parallel cohort implementation.

## Scorer-side changes that would reopen the decision

The owning repository is `stSoftwareAU/NEAT-AI-scorer`. It is not declared in
NEAT-AI's `deno.json`; NEAT-AI resolves the binary at run time. No
NEAT-AI-scorer issue tracks these changes yet; a search of its issues for
"cohort" finds only #683 and unrelated issues. NEAT-AI's `gh` access cannot file
one there.

1. Let the cohort preflight fall back on its own when the union's shared
   fraction is low, using the hashing it already does.
2. Keep the parsed creatures on fallback (recurrent or union cap) instead of
   loading them again.
3. Host `--cohort` alongside `--race-stdio`.

Once those exist, NEAT-AI's change is to forward the flag in
`src/score/BatchRustScorerBridge.ts` behind the probe, and this bench decides
the question again.

## Not measured

- The GPU backend. This host has no adapter. The only shapes `auto` would send
  to the GPU are the width-48 ones, plus shallow production shapes the bench
  does not model. On a GPU host, `COHORT_BENCH_DIRECTORY_GPU=auto` moves
  directory mode for those shapes to the GPU, while cohort mode (CPU only) and
  the solo reference (always CPU, see Backend routing) stay on the CPU. `on`
  also forces the deep shapes onto the scratch kernel. The `recurrent` shape is
  in the list because `forwardOnly` plays no part in the GPU hostability check
  (`rust_scorer/src/multi_score.rs:1104-1107` at `c6af5d9`), so its directory
  fallback goes to the GPU under `auto` like any width-48 shape. A GPU host
  would run:

  ```bash
  COHORT_BENCH_DIRECTORY_GPU=auto COHORT_BENCH_SHAPES=near-clone,mixed,diverse,recurrent,many-near-clone,many-diverse COHORT_BENCH_RECORDS=65536 COHORT_BENCH_BUDGET_MS=20000 deno run -A bench/RustScorerCohort.ts <path>/rust_scorer --out <file>.jsonl
  ```
- Production-scale cohorts larger than 64, and recurrent production-scale
  creatures. Production scale here is the AGENTS.md size; a larger creature
  reaches the union cap with fewer diverse creatures.
- Confirmed improvements per hour in a live evolution run. `--cohort` is not
  wired into any NEAT-AI path. The equal-budget rates above come from synthetic
  cohorts.

## Reproduce

```bash
# In a NEAT-AI-scorer checkout
cargo build --release -p rust_scorer --bin rust_scorer

# In NEAT-AI: all ten shapes at 8,192 records
COHORT_BENCH_RECORDS=8192 COHORT_BENCH_BUDGET_MS=10000 deno run -A bench/RustScorerCohort.ts <path>/rust_scorer --out docs/evidence/issue-4222-cohort-bench.jsonl

# In NEAT-AI: all ten shapes at 65,536 records
COHORT_BENCH_RECORDS=65536 COHORT_BENCH_BUDGET_MS=20000 deno run -A bench/RustScorerCohort.ts <path>/rust_scorer --out docs/evidence/issue-4222-cohort-bench-65k.jsonl
```
