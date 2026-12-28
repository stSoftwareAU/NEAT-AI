# ⚙️ WASM Troubleshooting

WASM (WebAssembly) activation is **mandatory** in NEAT-AI. There is no
JavaScript fallback. The library initialises the WASM backend automatically;
callers do not need to call any init function or set environment variables.

This document covers WASM init/load failures, JSR-hosted (JavaScript Registry)
worker pre-fetch, runtime panics, and recovery behaviour. See the index in
[`../TROUBLESHOOTING.md`](../TROUBLESHOOTING.md) for other categories.

## Table of contents

- [WASM module not found or failed to compile](#-wasm-module-not-found-or-failed-to-compile)
- [WASM module not initialised](#-wasm-module-not-initialised)
- [WASM memory model mismatch (Issue #3743)](#-wasm-memory-model-mismatch-issue-3743)
- [WASM in Deno Workers vs Main Thread](#-wasm-in-deno-workers-vs-main-thread)
- [JSR-hosted NEAT-AI in your own workers (Issue #2545)](#-jsr-hosted-neat-ai-in-your-own-workers-issue-2545)
- [RuntimeError: unreachable](#-runtimeerror-unreachable)
- [WASM panic recovery](#-wasm-panic-recovery)

## ⚠️ WASM module not found or failed to compile

**Symptoms:**

- `WASM activation: pkg not found at the canonical package location.`
- `WASM activation could not be loaded. Ensure the NEAT-AI package is installed
  correctly. WASM activation is required.`

**Causes:**

1. The `wasm_activation/pkg/` directory is missing or incomplete.
2. Network connectivity issues when loading from JSR (for `https://` URLs).
3. Insufficient Deno permissions.

**Solutions:**

- Verify the NEAT-AI package includes `wasm_activation/pkg/` with at least:
  - `wasm_activation.js`
  - `wasm_activation_bg.wasm`
- Ensure Deno has `--allow-read` (for local files) and `--allow-net` (for JSR).
- If the vendored bundle is missing or stale, re-sync it by running the
  repo-root `./build.sh`. This does **not** build WASM from source — it syncs
  the pre-built, vendored WASM bundle (`wasm_activation/pkg`) from the pinned
  NEAT-AI-core release into your checkout:
  ```bash
  ./build.sh
  ```

## ⚠️ WASM module not initialised

**Symptoms:**

- `WASM module not initialised`

**Causes:**

- Calling activation methods before the WASM module has finished loading. This
  can happen in custom worker setups that bypass the standard initialisation.

**Solutions:**

- Use the standard `Creature.activate()` API which handles initialisation
  transparently.
- In custom worker setups, ensure `initWasmActivationSync()` is called with the
  correct JS bindings and WASM binary payload before activating creatures.

## 📏 WASM memory model mismatch (Issue #3743)

NEAT-AI-core dual-ships two activation bundles from the same sources. They
export the same surface and produce bit-identical `f32` results; only the
address size of their linear memory differs.

| Release asset                       | Linear memory | Ceiling              |
| ----------------------------------- | ------------- | -------------------- |
| `wasm_activation-wasm64-pkg.tar.gz` | `(memory i64` | none in practice     |
| `wasm_activation-pkg.tar.gz`        | `(memory i32` | 4 GiB (65 536 pages) |

NEAT-AI pins the **wasm64** asset. `deno.json` `neatCore.memoryModel` declares
which one, `./build.sh` downloads the matching asset, and the bytes are checked
against that declaration three times — because a wasm32 copy under a wasm64 pin
runs perfectly right up to the 4 GiB wall it was supposed to remove.

```mermaid
flowchart TD
    Pin["deno.json neatCore.memoryModel"] --> Asset["build.sh picks the release asset"]
    Asset --> Extract["Extract wasm_activation/pkg"]
    Extract --> GateA{"memory section i64?"}
    GateA -- no --> FailA["Abort the download — no wasm32 fallback"]
    GateA -- yes --> PinFile["Write EXPECTED_WASM_MEMORY_MODEL<br/>into src/wasm/WasmBundleSha256.ts"]
    PinFile --> Verify["build.sh --verify-only (quality.sh)"]
    Verify --> GateB{"vendored bytes still i64?"}
    GateB -- no --> FailB["quality.sh fails"]
    GateB -- yes --> Load["initWasmActivation / worker handshake"]
    Load --> GateC{"instantiated bytes i64?"}
    GateC -- no --> FailC["WasmError MODULE_NOT_LOADED<br/>every WASM-only op fails loud"]
    GateC -- yes --> Ready["Activation ready"]
```

**Symptoms:**

- `WASM bundle memory model mismatch for …: pinned as wasm64 but the module
  declares wasm32 linear memory`
- `./build.sh --verify-only` (and therefore `./quality.sh`) failing with
  `does not match deno.json neatCore.rev (…) or neatCore.memoryModel (…)`.

**Causes:**

- A vendored `wasm_activation/pkg` left over from a wasm32 pin, or hand-copied
  from a wasm32 release asset.
- A NEAT-AI-core revision whose `wasm-bundle.yml` run did not publish the
  Memory64 asset.

**Solutions:**

- Run `./build.sh` to re-fetch the asset the pin declares. It re-writes
  `EXPECTED_WASM_MEMORY_MODEL` alongside the SHA-256 pin; commit `deno.json`,
  `wasm_activation/pkg/**` and `src/wasm/WasmBundleSha256.ts` together.
- To roll back to wasm32 deliberately, set `neatCore.memoryModel` to `"wasm32"`
  in `deno.json` and re-run `./build.sh`. Nothing falls back on its own.
- Growing linear memory uses a **BigInt** page delta on Memory64
  (`growWasmMemory` in `src/wasm/WasmMemoryModel.ts`). A `Number` delta is
  rejected rather than truncated.

> [!IMPORTANT]
> wasm64 lifts the **WASM linear-memory** ceiling only. Out-of-memory aborts
> that name the V8 heap (`Ineffective mark-compacts near heap limit`, exit 133)
> are a different address space — see
> [`MEMORY.md`](./MEMORY.md#-the-two-memory-ceilings-issue-3743).

## 🧵 WASM in Deno Workers vs Main Thread

**Main thread:** WASM auto-initialises at module evaluation time. No action
required.

**NEAT-AI worker system:** The parent thread pre-loads the WASM payload and
sends it to workers during initialisation. Workers call
`initWasmActivationSync()` with the received payload.

**Independent Deno Workers:** If your Deno Worker imports NEAT-AI directly,
auto-initialisation runs at module load. Ensure the worker has `--allow-read`
and/or `--allow-net` permissions.

**Common worker issues:**

- `Worker WASM activation payload missing` — The parent thread did not send the
  WASM payload. Call `fetchWasmForWorkers()` before spawning workers.
- `Worker WASM activation init failed` — Synchronous init returned false. Check
  for re-entrancy issues or payload corruption.
- `Worker init timed out after Ns` — Increase the timeout by setting
  `NEAT_AI_WORKER_INIT_TIMEOUT_MS` (default: 60,000 ms, minimum: 1,000 ms).

### 🔎 Init-phase timing diagnostics (Issue #3494)

Every worker init emits one compact, always-on `info` line so a rare init stall
is diagnosable from the log alone (no debug flag to enable after the fact). The
shape is a **contract** — GRQ health tooling matches on the fixed
`[WasmWorkerInit]` prefix and field keys, so treat them as stable:

```text
[WasmWorkerInit] worker=worker-3 outcome=ok handshakeMs=42 cache=hit \
  cacheDir=/home/u/.cache/neat-ai/wasm bundleBytes=1234567 bundleLoadMs=3 \
  glueImportMs=12 instantiateMs=27 wasmTotalMs=42 workerError=none
```

- `cache` is `hit` / `miss` / `disabled` / `local` / `unknown`. `disabled` means
  no cache directory could be resolved, so **every** start fetches over the
  network — set `NEAT_AI_WASM_CACHE_DIR` (or `XDG_CACHE_HOME` / `HOME`) to
  restore caching.
- The WASM phase timings (`bundleLoadMs`, `glueImportMs`, `instantiateMs`) are
  measured on the parent/main thread by `initWasmActivation`.

On a handshake timeout the same breakdown is embedded in the thrown error
message (after the trailing `Error:` token of the slot-retry warning, or of the
`evolveDir` slot-retire warning). Because the worker never answered, the
**child's** internal phases are unknowable, so the message reports only what the
parent can see and says so explicitly rather than printing zeros:

```text
[WasmWorkerInit] Worker init: no response after 60s (worker=worker-3). \
  Parent-observed: handshakeMs=60000 parentStallMs=0 loopBlockedMs=0 \
  spawnToInitMs=12 workerError=none heartbeat=none wasm[cache=hit …]. \
  Child WASM phase timings unknown — the worker never answered the init \
  handshake. The parent stayed responsive throughout, so the missing \
  heartbeat is a real signal: …
```

The timeout still fires and carries the same diagnostics, but a failed slot no
longer falls back to direct (main-thread) execution. Four pools start their
slots through [`startWorkerSlots`](../../src/workers/WorkerSlots.ts): the
discovery replay pool (`setupWorkerPool`), `DiscoveryRunner.discoverDir`,
`scanForSquashImprovements` and `EpisodeWorkerPool`. A slot that fails its
handshake there is terminated and retried once on a fresh worker thread, and
dropped if the retry fails too. When no slot starts, `WorkerInitFailedError` is
thrown. A pool that prefers direct execution — a single-worker discovery or
replay pool, or an episode pool built with `direct: true` — has no worker thread
to retry on, so it rethrows the raw init error. The `evolveDir` pool
(`initEvolveWorkers`) does not use `startWorkerSlots` and does not retry: it
retires a failed slot on the first failure, logs the slot-retire warning, and
continues with the remaining workers; it also throws `WorkerInitFailedError`
when no slot starts. The diagnostics contract is defined in
`src/wasm/WasmInitDiagnostics.ts`.

#### Whose time is it? (GRQ #4238)

A GRQ-13 run reported `handshakeMs=895250` — 14m 55s — against a 60s deadline,
because the counter was a raw elapsed-time read taken inside the timeout
callback: when the parent's own event loop is blocked the timer fires late, and
the overshoot was billed to the child. The window is now split into fields that
cannot absorb each other's time:

| Field           | Measures                                                        |
| --------------- | --------------------------------------------------------------- |
| `handshakeMs`   | What the parent observed. **Never exceeds the timeout.**        |
| `parentStallMs` | How late the timeout callback fired. Parent-side by definition. |
| `loopBlockedMs` | Longest event-loop block sampled _inside_ the window.           |
| `spawnToInitMs` | Spawn → init request, so parent pre-work is not handshake time. |
| `heartbeatMs`   | When the child announced itself (Issue #3771).                  |

The verdict sentence follows the signals rather than a fixed candidate list:

```mermaid
flowchart TD
    T[Init handshake timed out] --> HB{heartbeat received?}
    HB -- yes --> C["Child started, then stalled<br/>CPU starvation or stuck init"]
    HB -- no --> P{"parentStallMs or loopBlockedMs<br/>> 250 ms?"}
    P -- "no (parent responsive)" --> N["Child never reached its entry point<br/>so it never began loading WASM<br/>spawn starvation or OOM"]
    P -- "yes (parent blind)" --> U["No evidence about the child —<br/>a blocked parent cannot hear a heartbeat.<br/>Fix the parent-side stall first"]
```

A missing heartbeat is only evidence about the child while the parent stayed
responsive; a blocked parent could not have heard one, so the diagnostic says so
instead of convicting the child.

### 🔐 Bundle integrity check (Issue #3680)

The disk cache lives in an environment-controlled directory
(`NEAT_AI_WASM_CACHE_DIR`, else `XDG_CACHE_HOME`, else
`$HOME/.cache/neat-ai/wasm`), so cached bytes are treated as untrusted. Before
the bundle is instantiated its SHA-256 is compared with the pin generated into
`src/wasm/WasmBundleSha256.ts` by `./build.sh` — a constant that travels with
the published package and is covered by Deno's own JSR/lockfile integrity
checks.

```mermaid
flowchart TD
    Start[loadWasmBundleBytes] --> Local{file: URL?}
    Local -- "yes (local build)" --> Read[Read vendored bundle<br/>no cache, no network]
    Local -- no --> Hit{Cache entry present?}
    Hit -- yes --> VerifyC{SHA-256 == pin?}
    VerifyC -- yes --> Serve[Serve cached bytes offline]
    VerifyC -- "no (poisoned)" --> Purge[Log integrity failure<br/>delete cache entry]
    Hit -- no --> Fetch[Fetch with bounded backoff<br/>each attempt capped at 60 s]
    Purge --> Fetch
    Fetch --> VerifyF{SHA-256 == pin?}
    VerifyF -- yes --> Persist[Persist to cache] --> Serve
    VerifyF -- no --> Fail[Throw integrity error<br/>nothing cached, nothing instantiated]
```

**Symptoms:** a startup error, or an error-level log line containing
`WASM bundle integrity check failed`.

**Solutions:**

- On a **cached** bundle the entry is deleted and re-fetched automatically; the
  log line names the cache path, so check who can write to that directory.
- On a **fetched** bundle the load fails loud and nothing is cached — the bytes
  served for the pinned version are not the published ones.
- After bumping the NEAT-AI-core pin, run `./build.sh` so the runtime pin is
  regenerated with `wasm_activation/pkg/**` and `deno.json`. A stale pin is
  caught by `test/wasm/WasmBundleIntegrity.ts` rather than by a permanent
  re-fetch loop in production.

The local (`file:`) build path is unaffected: those bytes come from the
checked-out tree, not a mutable cache.

**Stalled fetch (Issue #4048).** On a cache miss each fetch attempt — the
request and the body read — is bounded by `WASM_BUNDLE_FETCH_TIMEOUT_MS` (60 s,
in `src/wasm/WasmBundleCache.ts`; override per call with `fetchTimeoutMs`). A
connection that accepts and then stalls is retried by the backoff, logging a
`WASM bundle fetch attempt N/M failed` warning per timed-out attempt, and after
the last attempt start-up fails loud with an error naming the timeout
(`timed out after 60000ms`).

## 🌐 JSR-hosted NEAT-AI in your own workers (Issue #2545)

**Symptoms:**

- Parent process is run with `--allow-net`, yet a Deno Worker spawned by your
  application logs:

  ```
  Failed to initialise WASM activation module:
    NotCapable: Requires net access to "jsr.io:443",
    run again with the --allow-net flag
      at Module.__wbg_init (https://jsr.io/.../wasm_activation.js:...)
      at initWasmActivation (https://jsr.io/.../WasmModuleLoader.ts:...)
      at WasmAutoInit.ts:...
  ```

- The library silently degrades onto the slow path (or, since Issue #1263, fails
  fast — prior to that release the Rust panic surfaced as
  `RuntimeError: unreachable`).

**Cause.** When NEAT-AI is consumed from JSR (`https://jsr.io/...`),
`WasmModuleLoader.ts` resolves the WASM payload to an `https:` URL and calls the
wasm-bindgen `fetch(URL)` path. That path needs `net` permission on `jsr.io:443`
_inside the worker scope_. Two ways the permission can be missing even when the
parent has `--allow-net`:

1. **Older Deno** (pre-2.5). `Worker.deno.permissions` defaulted to `none` for
   spawned workers. Parent permissions did not flow into the worker. This is the
   most common cause for the production stack traces seen in Issue #2543.
2. **Explicit narrowing.** Application code passes
   `new Worker(url, { deno: { permissions: { net: ["api.example.com"] } } })` to
   lock the worker down to a specific host. `jsr.io` is not on the list, so the
   wasm-bindgen `fetch(URL)` is denied.

**Recommended fix — pre-fetch the payload in the parent and forward it.**

The library exposes a stable, in-process payload-passing API that bypasses
network access in the worker entirely. Have the parent fetch once, then send the
bytes over `postMessage` or a shared module:

```typescript
import {
  fetchWasmForWorkers,
  initialiseWasmActivationFromPayload,
  loadWasmActivationInitPayloadAsync,
} from "@stsoftware/neat-ai";

// --- In the parent (has --allow-net) ---
await fetchWasmForWorkers(); // Populates the in-memory cache.
const payload = await loadWasmActivationInitPayloadAsync();
const worker = new Worker(new URL("./worker.ts", import.meta.url).href, {
  type: "module",
});
worker.postMessage({ kind: "wasm-init", payload });

// --- In the worker (no --allow-net required) ---
self.onmessage = async (ev) => {
  if (ev.data?.kind === "wasm-init") {
    await initialiseWasmActivationFromPayload(ev.data.payload, false);
    // ... continue with creature work
  }
};
```

Because `initialiseWasmActivationFromPayload()` calls `initWasmActivationSync`
with the bytes, the worker never reaches the `fetch(URL)` path and therefore
never needs `net` permission. This works under both old and new Deno, and under
narrowed worker permission lists.

The parent-side `https:` load is cache-first (Issue #4097).
`loadWasmActivationInitPayloadAsync()` reads the JS glue and the binary through
the same SHA-pinned on-disk cache as the bundle loader
(`loadWasmActivationPayloadCacheFirst` in
`src/workers/WasmActivationPayload.ts`):

- **Warm cache:** both files are served from disk with **no network access**, so
  the pre-fetch succeeds during a jsr.io outage. Each file is checked against
  its own pin before it is used: `EXPECTED_WASM_BUNDLE_SHA256` for the binary
  and `EXPECTED_WASM_GLUE_SHA256` for the glue, both in
  `src/wasm/WasmBundleSha256.ts`.
- **Cold cache** (or a rejected cache entry): each file is fetched with the
  bounded retry and backoff of `loadWasmBundleBytes`. Each attempt, covering the
  request and its body, is capped at 60 s (`WASM_BUNDLE_FETCH_TIMEOUT_MS`, Issue
  #4048). A verified file is persisted, so the next start is offline again. When
  no cache directory can be resolved, caching is disabled and every start is a
  cold load.

If the cache is cold and the fetch still fails, or a fetched file misses its
pin, the call rejects with `WasmError` reason `MODULE_NOT_LOADED`. The message
names both URLs (for example "timed out after 60000ms"), the same failure mode
as a non-OK response, so start-up does not hang.

The single-shot, uncached `https:` fetch from Issue #4035 has been removed
(Issue #4097). Its stall guard now covers this cache-first path: each attempt is
capped at 60 s with bounded retries (Issue #4048), and a stalled peer rejects
with a `WasmError` (reason `MODULE_NOT_LOADED`) instead of hanging start-up.

**Alternative — upgrade Deno and rely on default inheritance.** From Deno 2.5
onwards, workers spawned with no explicit `deno.permissions` inherit the
parent's permissions, so a parent with `--allow-net` is sufficient on its own.
This is the simplest fix when you control the host's Deno version.

**Sequence of events:**

```mermaid
sequenceDiagram
    participant Parent as Parent (--allow-net)
    participant Worker as Worker (no --allow-net)
    participant JSR as jsr.io

    Parent->>JSR: fetch(wasm_activation.js + .wasm) on a cache miss only
    JSR-->>Parent: bytes
    Parent->>Parent: cache payload
    Parent->>Worker: spawn + postMessage(payload)
    Worker->>Worker: initialiseWasmActivationFromPayload(payload)
    Note over Worker: initWasmActivationSync — no fetch, no net permission
```

**Why not just pass `deno: { permissions: "inherit" }` automatically?**

In stable Deno 2.x, `Worker.deno.permissions` is gated by
`--unstable-worker-options`. Setting `permissions: "inherit"` unconditionally
inside the library makes worker spawn fail for every consumer that has not opted
into that flag. Once that gate is removed, the library can adopt explicit
inheritance internally; until then, the pre-fetch helpers above are the
supported workaround.

## 💥 RuntimeError: unreachable

**Symptoms:**

- `RuntimeError: unreachable` during activation in long-running workloads.

**Cause:** WASM heap exhaustion from too many cached `CompiledNetwork` instances
(Issue #1338).

**Solutions:**

- The LRU (Least Recently Used) cache automatically evicts old entries. A
  configured `Neat` run sizes it from your population, so the **effective
  default is `populationSize * 2`** cached instances; the bare `512` is only the
  low-level module fallback used when the LRU is driven directly without a
  `Neat` config. Reduce the limit if memory is tight:
  ```typescript
  import { setMaxCachedWasmCreatureActivations } from "@stsoftware/neat-ai";
  setMaxCachedWasmCreatureActivations(256);
  ```
  The package exposes a single entry point, `@stsoftware/neat-ai`; every public
  symbol is re-exported from it, so there are no subpath specifiers.
- Reduce parallel creature count or population size.

## 🧪 Producer-gate WASM compile rejects (Issue #2672)

**Symptoms:**

- Log lines that begin with
  `[Offspring] dropping offspring that fails WASM
  compile` or
  `[Mutator] reverting mutation that fails WASM compile`.
- New files appearing under `.diagnostics/` with the prefixes
  `offspring-wasm-compile-trap-<uuid>-*` or
  `mutator-wasm-compile-trap-<operator>-<uuid>-*`.

**Cause:** the producer-gate
([`ensureProducerOutputCompiles`](../../src/wasm/ProducerCompileGuard.ts))
attempted to build a `CompiledNetwork` from a freshly bred or mutated creature
and the WASM constructor trapped (typically `RuntimeError: unreachable`). Rather
than letting the bad topology contaminate training, the producers drop the
offspring (`Offspring.breed`) or revert the creature's whole turn to mutate
(`Mutator.mutate`) and write a diagnostic dump.

**Where the dumps land:**

- `.diagnostics/offspring-wasm-compile-trap-<childUuid>-*` — written by
  `src/architecture/Offspring.ts` when the gate rejects an offspring after
  breeding.
- `.diagnostics/mutator-wasm-compile-trap-<mutationOperator>-<creatureUuid>-*` —
  written by `src/NEAT/Mutator.ts` when the gate rejects a mutated creature.

Each dump consists of several files sharing the same timestamp suffix:

- `*-error-*.txt` — the typed error message with stack trace.
- `*-mother-*.json` / `*-father-*.json` — parent exports (offspring path only).
- `*-offspring-*.json` / `*-creature-*.json` — the post-fix creature export.
- `*-context-*.json` — the replay metadata described below.

**Replay metadata** (`*-context-*.json`):

| Field                       | Path      | Meaning                                                        |
| --------------------------- | --------- | -------------------------------------------------------------- |
| `motherUuid` / `fatherUuid` | offspring | parent stable identifiers                                      |
| `offspringUuid`             | offspring | child stable identifier                                        |
| `breedSeed`                 | offspring | active PRNG seed at the time of the breed, or `"n/a"`          |
| `mutationName`              | mutator   | the operator that was just applied (e.g. `ADD_NODE`)           |
| `creatureUuid`              | mutator   | creature stable identifier                                     |
| `prngSeed`                  | mutator   | active PRNG seed, or `"n/a"` when the RNG was unseeded         |
| `prngSeeded`                | both      | whether the active RNG was deterministic                       |
| `trapMessage`               | both      | the `WasmBinaryValidator` trap message                         |
| `preFixOffspring`           | offspring | post-splice export _before_ `fix()` ran                        |
| `preMutationCreature`       | mutator   | the creature as core was given it, _before_ its turn to mutate |
| `neuronCount` etc.          | both      | shape summary at the time of rejection                         |

**Replaying offline:**

1. Pull the four files out of `.diagnostics/` for a single timestamp.
2. Re-seed the RNG (`createSeededRng(breedSeed)` / `createSeededRng(prngSeed)`)
   so any RNG-dependent repair step replays.
3. For offspring: load the parent JSONs with `Creature.fromJSON` and call
   `Offspring.breed(mother, father, …)`; the same combination of seed + parents
   reproduces the failure.
4. For mutator: load `preMutationCreature` with `Creature.fromJSON`, call
   `mutator.mutateCreature(creature, Mutation[mutationName])`, which repairs it
   too, then `mutator.repairAfterMutation(creature)` — the gate should reject
   again, confirming the dump is replay-ready.

> [!TIP]
> The dump filename prefixes are intentionally greppable. To list every
> producer-gate rejection in a run:
>
> ```bash
> ls .diagnostics/ | grep -E '^(offspring|mutator)-wasm-compile-trap-'
> ```

## 💥 WASM panic recovery

**Symptoms:**

- `RuntimeError: unreachable` thrown from within WASM activation
- Subsequent activation or dispose calls fail with ownership errors

**Cause:** A WASM panic (e.g., from an assertion failure in the Rust activation
code) leaves the WASM instance in an unrecoverable state. Prior to Issue #2207
and #2212, attempting to dispose a creature after a WASM panic would throw a
second error, and fitness evaluation would propagate the panic as an
unrecoverable crash.

**Current behaviour (Issue #2207, #2212):**

- **Fitness evaluation** now catches WASM panics gracefully and assigns the
  worst possible fitness score to the affected creature, allowing evolution to
  continue with the rest of the population.
- **Disposal after panic** detects the corrupted WASM state and skips the normal
  disposal path, preventing secondary errors from masking the original panic.
- **Logging** records the panic details so the root cause can be investigated.

**What you should do:**

- If panics are frequent, check for numerical overflow in your training data or
  extreme weight/bias values. Enable weight and bias regularisation to prevent
  extreme values.
- WASM panics are non-deterministic in multi-threaded workloads — a single panic
  does not indicate a systematic problem.

## See also

- [Compute / WASM cluster](../GPU_ACCELERATION.md) for the GPU and WASM compute
  layer.
- [Memory troubleshooting](MEMORY.md) for WASM cache sizing and OOM
  (out-of-memory) recovery.
- [Performance troubleshooting](PERFORMANCE.md) when WASM appears slow.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
