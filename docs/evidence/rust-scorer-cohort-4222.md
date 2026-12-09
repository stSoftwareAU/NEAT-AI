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
  files. Each shape has 64 creatures; each mode runs 3 repeats with the order
  alternating.
- Synthetic public fixtures only: 32 inputs, 2 outputs, two dense hidden layers.
  Width 48 gives 130 neurons and 3,936 synapses per creature; width 256 gives
  546 neurons and 74,240 synapses (`neuronsPerCreature` and
  `synapsesPerCreature` in the JSONL). The recurrent shape adds one self-loop
  (3,937 synapses).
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

## Results

### 8,192 records

| shape            | activations per record, cohort vs directory | directory median ms | cohort median ms | cohort / directory | status                |
| ---------------- | ------------------------------------------- | ------------------- | ---------------- | ------------------ | --------------------- |
| near-clone       | 1,869 vs 6,272 (0.30×)                      | 91                  | 98               | 1.07               | hosted                |
| diverse          | 6,272 vs 6,272 (1.00×)                      | 90                  | 100              | 1.12               | hosted                |
| mixed            | 4,093 vs 6,272 (0.65×)                      | 88                  | 97               | 1.10               | hosted                |
| recurrent        | not reported (fallback)                     | 171                 | 234              | 1.37               | fallback to directory |
| large-near-clone | 2,751 vs 32,896 (0.08×)                     | 1,695               | 1,585            | 0.94               | hosted                |
| large-diverse    | 32,896 vs 32,896 (1.00×)                    | 1,701               | 1,849            | 1.09               | hosted                |

### 65,536 records

| shape            | activations per record, cohort vs directory | directory median ms | cohort median ms | cohort / directory | status |
| ---------------- | ------------------------------------------- | ------------------- | ---------------- | ------------------ | ------ |
| near-clone       | 1,869 vs 6,272 (0.30×)                      | 209                 | 126              | 0.61               | hosted |
| diverse          | 6,272 vs 6,272 (1.00×)                      | 214                 | 237              | 1.11               | hosted |
| mixed            | 4,093 vs 6,272 (0.65×)                      | 211                 | 177              | 0.84               | hosted |
| large-near-clone | 2,751 vs 32,896 (0.08×)                     | 3,353               | 1,885            | 0.56               | hosted |
| large-diverse    | 32,896 vs 32,896 (1.00×)                    | 3,448               | 3,624            | 1.05               | hosted |

- Near-clone cohorts gain once the corpus is large enough for the forward pass
  to outweigh loading: 0.61× and 0.56× at 65,536 records.
- Mixed is 0.84× at 65,536 records and 1.10× at 8,192.
- Diverse is 5–12% slower, the cost of union bookkeeping with nothing shared: 5%
  for large-diverse at 65,536, 12% for diverse at 8,192.
- At 8,192 records large-near-clone saved about 6% despite 0.08× activations,
  because loading the 64 creature files dominates at that size.
- Dense layers make one changed weight dirty the whole downstream layer, so a
  near-clone cohort pays about 0.30× the directory activations at width 48, not
  1/64.

## Parity

- Every shape has the same key set and the same ranking by error in both modes
  (`orderIdentical` is true in all 11 rows).
- No hosted row is bit-identical. `maxAbsErrorDiff` measures `error` only; its
  largest value across both files is 7.2e-16 (large-near-clone, 65,536 records).
  The files record no score differences.
- NEAT-AI-scorer#683 states that cohort results are bit-identical to scoring
  each creature alone. This bench never scores creatures one at a time, so it
  cannot say which mode carries the last-bit drift.
- No selection change was observed. The recurrent shape fell back to the
  directory path in both runs and was bit-identical (`maxAbsErrorDiff` 0).

## Fallback, setup and I/O cost

- Recurrent cohort: the scorer writes one stderr line,
  `[cohort] fallback to directory mode: creature '…' is recurrent (forwardOnly=false)`.
  Results are unchanged, but the cohort run takes 1.37× the directory wall time
  at 8,192 records (234 ms vs 171 ms). The creatures are loaded for the union
  attempt and again for the directory path. That is scorer-side behaviour, not
  visible in this repository.
- Creature-file writes (`writeMs`, outside the timed runs, both files): 59–77 ms
  per 64 medium creatures and 1,090–1,212 ms per 64 large ones. The large figure
  is the same order of magnitude as directory scoring of the large shapes at
  8,192 records (1,695 and 1,701 ms).
- Other refusals named by the scorer (not exercised here): costs other than
  MSE/RMSE, HYPOT/HYPOTv2/MEAN squashes, and unions over 65,536 nodes.
  `--cohort` is rejected with `--race-stdio` and `--gpu on`, and it runs on the
  CPU. These are scorer-side claims this document does not check.

## Decision

NEAT-AI does not forward `--cohort`. Production scoring is unchanged.

- (a) Only near-clone cohorts gain. Generation populations are bred and mixed
  (0.84× at 65,536 records, 1.10× at 8,192), and a diverse population is 5–12%
  slower. The gain is not proven for ordinary evolution.
- (b) No cheap selector exists. The scorer's preflight refuses only cohorts it
  cannot host cohorts; it does not decline a hostable cohort that shares little.
  The issue rules out an extra scoring scan or TypeScript-side grouping to
  choose a mode.
- (c) Forwarding the flag would forfeit racing (`--race-stdio`, which `--cohort`
  is rejected with) and the scorer's GPU path. `--cohort` runs on the CPU, and
  NEAT-AI passes no `--gpu` flag, so it relies on the scorer's default.
- (d) The recurrent fallback measured here loads the creatures twice.

Discovery candidate sets are the near-clone case where the cohort pays. But
Discovery scores candidates one `worker.evaluate` call at a time
(`src/discovery/DiscoveryRunnerEvaluation.ts:60`,
`src/discovery/ReplayHelpers.ts:50`), so there is no native directory call to
put the flag on.

## Scorer-side changes that would reopen the decision

The owning repository is `stSoftwareAU/NEAT-AI-scorer`. It is not declared in
NEAT-AI's `deno.json`; NEAT-AI resolves the binary at run time.

1. Let the cohort preflight fall back on its own when the union's shared
   fraction is low, using the hashing it already does.
2. Keep the parsed creatures on fallback instead of loading them again.
3. Host `--cohort` alongside `--race-stdio`.

Once those exist, NEAT-AI's change is to forward the flag in
`src/score/BatchRustScorerBridge.ts` behind the probe, and this bench decides
the question again.

## Not measured

- The GPU backend (no adapter on this host).
- Production-scale creatures (about 10,000 neurons). 64 diverse creatures of
  that size exceed the 65,536-node union cap.
- Confirmed improvements per hour in a live run. `--cohort` is not wired into
  any NEAT-AI path.

## Reproduce

```bash
# In a NEAT-AI-scorer checkout
cargo build --release -p rust_scorer --bin rust_scorer

# In NEAT-AI: all six shapes at 8,192 records
COHORT_BENCH_RECORDS=8192 deno run -A bench/RustScorerCohort.ts <path>/rust_scorer --out docs/evidence/issue-4222-cohort-bench.jsonl

# In NEAT-AI: the five shapes at 65,536 records
COHORT_BENCH_RECORDS=65536 COHORT_BENCH_SHAPES=near-clone,diverse,mixed,large-near-clone,large-diverse deno run -A bench/RustScorerCohort.ts <path>/rust_scorer --out docs/evidence/issue-4222-cohort-bench-65k.jsonl
```
