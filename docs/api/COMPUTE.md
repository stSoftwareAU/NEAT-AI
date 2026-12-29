# 🧵 Compute, WASM, and Multithreading

Worker entry points, WASM (WebAssembly) preloading, cache diagnostics, and the
core compensated neuron-pruning bridge for the compute layer that powers
`Creature.activate()`.

> **Acronyms:** API (Application Programming Interface), WASM (WebAssembly), JSR
> (JavaScript Registry), LRU (Least Recently Used), GC (Garbage Collection).

## 📦 Exports documented here

- `fetchWasmForWorkers`, `loadWasmActivationInitPayloadAsync`,
  `WasmActivationInitPayload`, `initialiseWasmActivationFromPayload`
- `disposeAllCachedWasmActivations`, `getCachedWasmActivationCount`,
  `getMaxCachedWasmCreatureActivations`, `setMaxCachedWasmCreatureActivations`,
  `getWasmActivationLruStats`, `resetWasmActivationLruStats`
- `CacheStats`, `getCacheStats`
- `corePruneNeuron`, `PruneNeuronStats`, `PruneNeuronOutcome`,
  `PruneNeuronSuccess`, `PruneNeuronRefusal`, `PruneReport`, `PruneBiasFold`,
  `PruneWeightShare`, `PruneUncompensated`, `PruneProxyStats` (the `WasmError`
  these can throw is documented in [Errors](ERRORS.md#️-wasmerror))

## ⚡ WASM preloading for workers

Issue #1285 / Issue #2545: call `fetchWasmForWorkers()` in the main thread
before spawning workers so WASM is fetched once and cached. Workers then receive
the cached payload instead of each fetching separately.

```typescript
import { fetchWasmForWorkers } from "@stsoftware/neat-ai";

// Main thread — call once before evolveDir() with threads > 1
await fetchWasmForWorkers();
```

> [!TIP]
> Call `fetchWasmForWorkers()` once before `evolveDir()` whenever `threads > 1`.
> This avoids each worker independently fetching and compiling the WASM binary,
> which can significantly reduce startup time in large-population runs.

### Consumer-owned worker bootstrap

For _consumer-owned_ Deno workers that import NEAT-AI from JSR (JavaScript
Registry) and may not have `--allow-net` to `jsr.io` inside the worker scope:

1. Fetch the payload with `loadWasmActivationInitPayloadAsync()` in the parent
   thread.
2. Send the resulting bytes to the worker via `postMessage`.
3. Inside the worker, bootstrap WASM by calling
   `await initialiseWasmActivationFromPayload(payload, wasmRequired)`.

```typescript
import {
  initialiseWasmActivationFromPayload,
  loadWasmActivationInitPayloadAsync,
} from "@stsoftware/neat-ai";
import type { WasmActivationInitPayload } from "@stsoftware/neat-ai";

// Parent
const payload: WasmActivationInitPayload =
  await loadWasmActivationInitPayloadAsync();
worker.postMessage({ type: "wasm-payload", payload });

// Worker — both arguments are required; the call resolves a Promise<void>.
// `wasmRequired: true` throws when no payload arrives instead of silently
// falling back to the slower TypeScript path.
worker.addEventListener("message", async (event) => {
  if (event.data.type === "wasm-payload") {
    await initialiseWasmActivationFromPayload(event.data.payload, true);
  }
});
```

See [`docs/troubleshooting/WASM.md`](../troubleshooting/WASM.md) for the full
pattern.

## 🔀 Using multiple threads

Workers are managed automatically by `Creature.evolveDir()` when `threads > 1`:

```typescript
const result = await creature.evolveDir("./data", {
  threads: 4, // Use 4 worker threads
  costName: "MSE",
  iterations: 100,
});
```

Workers handle evaluation, training, discovery, and breeding in parallel.

`evolveDir` uses real workers even with `threads: 1`, because training always
runs on the native `libneat_ai_backpropagation` (Issue #4241). A worker that
fails to initialise is retired rather than replaced by in-process execution:
in-process native work could not be released if its worker were quarantined
(Issue #4126). With `trainPerGen > 0`, `evolveDir` first refuses any cost other
than `MSE`, `MAE` or `RMSE` with `RustTrainDirError` (`COST`) (Issue #4309),
then loads the library once before starting workers and throws
`RustTrainDirError` (`LIBRARY_MISSING`) naming the searched paths when it cannot
(Issue #4262). It also stops at start-up when `libneat_ai` cannot be loaded or
is too old to have the training calls, because training needs both libraries
(Issue #4489). See
[Exiting when a worker cannot be stopped](../config/WORKERS.md#-exiting-when-a-worker-cannot-be-stopped).

## 🗃️ WASM cache control

Issues #1338, #1504, #1581: Control the WASM activation LRU (Least Recently
Used) cache size, query occupancy, and flush all cached entries. Data-generation
workloads that touch many creatures should lower the cache cap (e.g. 64–128) to
reduce WASM heap retention, and call `disposeAllCachedWasmActivations()` between
training runs to fully free WASM linear memory.

```typescript
import {
  disposeAllCachedWasmActivations,
  getCachedWasmActivationCount,
  getMaxCachedWasmCreatureActivations,
  getWasmActivationLruStats,
  resetWasmActivationLruStats,
  setMaxCachedWasmCreatureActivations,
} from "@stsoftware/neat-ai";

// Check current cache usage
const count = getCachedWasmActivationCount();

// Get the maximum cache size (default: 512)
const max = getMaxCachedWasmCreatureActivations();

// Reduce cache size if memory is tight
setMaxCachedWasmCreatureActivations(256);

// Inspect hit / miss / eviction counters
const stats = getWasmActivationLruStats();
resetWasmActivationLruStats();

// Free all WASM linear memory between runs
disposeAllCachedWasmActivations();
```

## 📊 Unified cache diagnostics

Issue #1616: `getCacheStats()` returns a `CacheStats[]` — one entry per
instrumented cache (the WASM compilation cache and the WASM activation LRU)
carrying that cache's hit/miss rates, eviction count, and size metrics. Use
these metrics to tune cache configuration for your workload.

```typescript
import { getCacheStats } from "@stsoftware/neat-ai";
import type { CacheStats } from "@stsoftware/neat-ai";

// One entry per instrumented cache, so iterate the array.
const stats: CacheStats[] = getCacheStats();
for (const cache of stats) {
  console.log(cache.name, cache.hits, cache.misses, cache.currentSize);
}
```

---

## ✂️ Compensated neuron pruning (core bridge)

Issue #4221: `corePruneNeuron(creature, uuid, stats?)` is the thin bridge to
NEAT-AI-core's Rust `prune_neuron` (Issue #3975). It removes one hidden neuron
from a `CreatureExport`, folds your measured mean activation into each target's
bias (`bias += weightSum · mean`) so the rest of the network keeps behaving as
before, cascades away any survivors left with no path, validates the result, and
carries `tags` and `frozen` (which core does not model) back onto the survivors.
The input export is not mutated; a new export comes back. Core decides what may
be removed and how — you supply only the candidate and your measurements, and no
scanning or heuristic is provided.

```typescript
import { corePruneNeuron } from "@stsoftware/neat-ai";
import type { CreatureExport } from "@stsoftware/neat-ai";

declare const exported: CreatureExport;
declare const hiddenUuid: string; // the hidden neuron you chose to remove

const outcome = corePruneNeuron(exported, hiddenUuid, { meanActivation: 0.37 });

if (outcome.ok) {
  const pruned = outcome.creature; // new CreatureExport
  console.log(outcome.transform); // "exact" | "approximate"
  console.log(outcome.biasFolds); // bias folded into each target
  console.log(outcome.uncompensated); // targets a bias fold could not repair
  console.log(outcome.cascadeNeurons); // survivors removed with no path left
} else {
  console.warn(outcome.reason, outcome.message); // e.g. "PROTECTED_NEURON"
}
```

A successful result reports:

- `transform` — `"exact"` or `"approximate"`, and the number of `passes` taken.
- `removedNeuron`, `cascadeNeurons`, `foldedNeurons`, `downgradedIfNeurons` and
  `splicedNeurons` — what was removed or rewritten besides the named neuron.
- `biasFolds` and `weightShares` — the compensation applied.
- `uncompensated` — targets that could not be compensated, each with a `reason`
  of `"NO_STATISTICS"` (no mean supplied) or `"AGGREGATE_TARGET"` (a squash such
  as `MAXIMUM` that a bias fold cannot compensate).

Refusals are values, not exceptions: an input or output neuron gives
`{ ok: false, reason: "PROTECTED_NEURON", message }` and an unknown uuid gives
`"UNKNOWN_NEURON"`. Faults throw a `WasmError` instead — `MODULE_NOT_LOADED`
when the WASM bundle is unavailable (there is no TypeScript fallback) and
`INVALID_REQUEST` for a non-finite statistic or a malformed core answer. See
[Errors](ERRORS.md#️-wasmerror).

Discovery's own removal path uses the same bridge; see
[`docs/DISCOVERY_ARCHITECTURE.md`](../DISCOVERY_ARCHITECTURE.md). The public
smoke test is `test/wasm/PublicPruneNeuron.ts`.

---

## 🔗 Related topics

- [Configuration reference](CONFIGURATION.md) — `threads` and
  `parallelEvaluation` sub-config control how workers are spawned.
- [Discovery](DISCOVERY.md) — discovery analysis runs through workers when
  `threads > 1`.
- [Creature](CREATURE.md) — `Creature.activate()` is the consumer of the WASM
  activation cache.
- [`docs/GPU_ACCELERATION.md`](../GPU_ACCELERATION.md) — GPU compute details.
- [`docs/PERFORMANCE_TUNING.md`](../PERFORMANCE_TUNING.md) — operational tuning.
- [`docs/troubleshooting/WASM.md`](../troubleshooting/WASM.md) — worker-init
  failure modes.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
