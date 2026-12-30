# 🧵 Workers and parallel evaluation

NEAT-AI (NeuroEvolution of Augmenting Topologies — Artificial Intelligence) runs
both fitness evaluation and heavy tasks (discovery, training, recording) on a
worker pool. These options size the pool, partition it between fast and heavy
roles, and control how creatures are distributed across workers during
evaluation.

A worker of `evolveDir` is not a Deno worker. It is a place in the run that does
one training at a time, and gives its work to threads inside `libneat_ai` (Issue
#4502). There are enough threads for every worker to train and to score or breed
at once, and one more for each discovery that may run at a time. A worker of
`evolveRL` is still a Deno worker, because it runs your environment.

```ts
import { createNeatConfig } from "@stsoftware/neat-ai";

const config = createNeatConfig({
  threads: 8,
  heavyTaskWorkerCount: 2,
  workerThreadCap: { maxMemoryMB: 8192, estimatedMemoryPerWorkerMB: 2048 },
  parallelEvaluation: { topologyGrouping: true },
});
```

## 📊 Quick reference

| Option                                       | Type      | Default                                                          | Description                                      |
| -------------------------------------------- | --------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| `threads`                                    | `integer` | `navigator.hardwareConcurrency + heavyTaskWorkerCount` (default) | Worker threads (min: 1)                          |
| `heavyTaskWorkerCount`                       | `integer` | `2`                                                              | Workers dedicated to discovery/training (min: 1) |
| `workerThreadCap.maxMemoryMB`                | `integer` | `0` (disabled)                                                   | Total memory budget for workers (MB)             |
| `workerThreadCap.estimatedMemoryPerWorkerMB` | `integer` | `2048`                                                           | Estimated memory per worker (MB)                 |
| `parallelEvaluation.topologyGrouping`        | `boolean` | `true`                                                           | Score same-topology creatures after one another  |
| `rustScorer.enabled`                         | `boolean` | `false`                                                          | Score datasets with the external Rust scorer     |

## 🧮 Sizing the pool

### `threads`

**Default:** `navigator.hardwareConcurrency + heavyTaskWorkerCount` | Type:
integer | Min: 1

Total worker threads. The default keeps the fast pool at ≥ one thread per
logical CPU even after partitioning.

### Worker thread cap

Cap worker thread count based on available memory (Issue #1569). This is opt-in
— when `maxMemoryMB` is not set (or `0`), behaviour is unchanged.

```ts
const config = createNeatConfig({
  threads: 16,
  workerThreadCap: {
    maxMemoryMB: 8192, // 8 GB memory budget
    estimatedMemoryPerWorkerMB: 2048, // 2 GB per worker (default)
  },
});
// Effective threads = min(16, floor(8192 / 2048)) = 4
```

| Field                        | Default        | Min | Description                                  |
| ---------------------------- | -------------- | --- | -------------------------------------------- |
| `maxMemoryMB`                | `0` (disabled) | `0` | Total memory budget in MB for worker threads |
| `estimatedMemoryPerWorkerMB` | `2048`         | `1` | Estimated memory per worker in MB            |

When `maxMemoryMB > 0`, the effective thread count is:
`min(threads, max(1, floor(maxMemoryMB / estimatedMemoryPerWorkerMB)))`.

A warning is logged when the thread count is capped.

## ⚡ Worker pool partitioning

Issue #2243: Control how workers are split between fast tasks (fitness
evaluation/scoring) and heavy tasks (discovery, training, recording).

```ts
const config = createNeatConfig({
  threads: 8,
  heavyTaskWorkerCount: 2, // 2 heavy workers, 6 fast workers
});
```

| Field                  | Default | Min | Description                                 |
| ---------------------- | ------- | --- | ------------------------------------------- |
| `heavyTaskWorkerCount` | `2`     | `1` | Workers dedicated to discovery and training |

Fast workers (`threads - heavyTaskWorkerCount`) handle fitness evaluation
exclusively and are never blocked by long-running discovery or training tasks.

**Partitioning is disabled when `threads <= 2`** — all workers share both roles
because there are too few workers to partition meaningfully.

**Validation (when `threads > 2`):** `heavyTaskWorkerCount` must be `< threads`
so at least one worker remains available for fast tasks.

## 🚀 Parallel evaluation

`parallelEvaluation.topologyGrouping` had creatures of one shape scored after
one another, so that a Deno worker could use the WASM (WebAssembly) of one for
the next as well (Issue #1862). It is still accepted, and no longer does
anything: the library's threads score without WASM, the largest creature first
(Issue #4506).

```ts
const config = createNeatConfig({
  parallelEvaluation: {
    topologyGrouping: true, // default
  },
});
```

| Option             | Type      | Default | Description                |
| ------------------ | --------- | ------- | -------------------------- |
| `topologyGrouping` | `boolean` | `true`  | Nothing, since Issue #4506 |

> [!TIP]
> Every worker handed to evaluation participates. To reserve capacity for
> concurrent training or discovery, size the heavy pool with
> `heavyTaskWorkerCount`. (Issue #3566 removed the inert
> `maxConcurrentEvaluations` cap, which defaulted to "no cap".)

## 🦀 Native Rust scorer

NEAT-AI's library scores creatures by itself. `rustScorer` hands them to the
external `rust_scorer` binary instead, which can use the GPU. When the binary is
missing or too old for what is asked, the library scores, and the log says so
once (Issue #4506).

Issue #3865: it used to be reachable only through `NEAT_AI_RUST_SCORER_*`
environment variables; it is now an option you can pass alongside the rest of
your configuration.

```ts
const config = createNeatConfig({
  rustScorer: {
    enabled: true, // default: false
    binaryPath: "/opt/bin/rust_scorer", // default: "rust_scorer" (via PATH)
    batch: true, // one invocation per generation (default)
    // `strict` is retired (Issue #3871): an exec/parse failure always throws.
    timeoutMs: 0, // 0 = no timeout
  },
});
```

| Field        | Type      | Default        | Description                                                                                 |
| ------------ | --------- | -------------- | ------------------------------------------------------------------------------------------- |
| `enabled`    | `boolean` | `false`        | Delegate dataset scoring to the Rust scorer                                                 |
| `binaryPath` | `string`  | `rust_scorer`  | Scorer executable (resolved via `PATH`)                                                     |
| `batch`      | `boolean` | `true`         | Whether it gets a whole generation at once. With `false`, the library scores the generation |
| `strict`     | `boolean` | _(retired)_    | Issue #3871 — an explicit `false` is now refused                                            |
| `timeoutMs`  | `integer` | `0` (no limit) | Per-invocation timeout in milliseconds (min: `0`)                                           |
| `env`        | `object`  | `{}`           | Extra environment variables for the child process                                           |

### Precedence

**An explicit option beats the environment, and the environment beats the
built-in default.** Set a field here and it wins outright; omit it and the
matching `NEAT_AI_RUST_SCORER_*` variable applies; omit both and the default
does. So `rustScorer: { enabled: false }` keeps the native path off even on a
host that exports `NEAT_AI_RUST_SCORER_ENABLED=1`.

```mermaid
flowchart LR
    OPT["NeatOptions.rustScorer<br/>(explicit option)"] --> RES{"createNeatConfig"}
    ENV["NEAT_AI_RUST_SCORER_*<br/>(environment)"] --> RES
    DEF["Built-in default"] --> RES
    RES --> CFG["config.rustScorer<br/>resolved once per run"]
    CFG --> BATCH["a generation<br/>(evolveDir)"]
    CFG --> PER["one creature<br/>(your calls of evaluateDir)"]
```

Omitting `rustScorer` entirely resolves to exactly the environment-derived
config, so a caller who sets nothing sees no change in behaviour. The
environment layer is read once and cached for the process; the merged result
belongs to one run and never writes back into that cache.

The environment variables themselves are listed in
[TROUBLESHOOTING.md](../TROUBLESHOOTING.md#-environment-variables-reference).

## 🛑 When a worker does not come back

A training that has not answered 30 seconds after its deadline is given up, and
its worker is quarantined: it gets no more work, and the run goes on with the
others. The thread is left to end by itself. It never keeps the process alive.
See
[Abandoning a task means cancelling it](../TIMEOUTS.md#-abandoning-a-task-means-cancelling-it-grq-4489).

When the system refuses some of the threads, the run goes on with those that
started, and the log says how many are missing. When it refuses all of them,
`evolveDir` throws a `WorkerInitFailedError`.

`exitOnUnreclaimableWorkers` ended the process when a Deno worker could not be
stopped. It is still accepted, and no longer does anything.

## ✅ Validation rules

- `threads` must be at least `1`.
- `heavyTaskWorkerCount` must be at least `1`, and strictly less than `threads`
  when `threads > 2`. Partitioning is disabled when `threads <= 2`.
- `workerThreadCap.estimatedMemoryPerWorkerMB` must be at least `1` if
  `maxMemoryMB > 0`.
- `rustScorer.timeoutMs` must be a non-negative integer.

## 👀 See also

- [Discovery](./DISCOVERY.md) — `maxConcurrentDiscoveries` interacts with
  `heavyTaskWorkerCount`.
- [Population sizing](./POPULATION.md) — the population cap and fine-tune
  fractions.
- [PERFORMANCE_TUNING.md](../PERFORMANCE_TUNING.md) — operational tuning for
  WASM caches, thread pools, memory management, and scaling.
- [PERFORMANCE_RESEARCH.md](../PERFORMANCE_RESEARCH.md) — WASM migration
  research and benchmark learnings.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
