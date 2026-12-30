# 🦀 Discovery / FFI Troubleshooting

The [NEAT-AI-Discovery](https://github.com/stSoftwareAU/NEAT-AI-Discovery) Rust
FFI (Foreign Function Interface) extension provides GPU (Graphics Processing
Unit) accelerated structural analysis. It is **optional** — if unavailable, the
discovery phase is skipped.

This document covers installing, locating, and loading the Rust library, GPU
backend selection, and the "discovery is enabled but not finding improvements"
diagnostic flow. See the index in
[`../TROUBLESHOOTING.md`](../TROUBLESHOOTING.md) for other categories.

## Table of contents

- [Installing libneat_ai](#-installing-libneat_ai)
- [A cache file cannot be used](#-a-cache-file-cannot-be-used)
- [Setting NEAT_AI_LIB_PATH](#-setting-neat_ai_lib_path)
- [Architecture mismatch errors (arm64 vs x86)](#-architecture-mismatch-errors-arm64-vs-x86)
- [Discovery is always optional](#-discovery-is-always-optional)
- [FFI permission denied](#-ffi-permission-denied)
- [No GPU detected](#-no-gpu-detected)
- [Discovery not finding improvements](#-discovery-not-finding-improvements)

## 🔧 Installing libneat_ai

**Symptom:** `isRustDiscoveryEnabled()` returns `false`, or a run stops with
"NEAT-AI needs its Rust library, libneat_ai.so, and it is in none of: …".

The options of evolution and discovery's caches are read in NEAT-AI's own Rust
library ([RUST_LIBRARY.md](../RUST_LIBRARY.md)). Every machine that evolves,
scores a folder or runs discovery needs it. NEAT-AI-Discovery is built into it,
at the commit that `neat-ai/Cargo.toml` names, so discovery needs no other
library. The package on JSR does not carry it, so install it from a checkout of
this repository:

```bash
cd NEAT-AI
./scripts/runlib.sh
```

The library goes to `~/.cargo/lib/`, and the program `neat_ai` to
`~/.cargo/bin/`. Discovery starts that program to do its GPU work outside the
evolution process, so keep the two from the same build. A process with
restricted permissions needs `--allow-ffi` as well.

`libneat_ai_discovery`, the separate library that earlier versions needed, is no
longer opened, and `NEAT_AI_DISCOVERY_LIB_PATH` is no longer read. Both can be
removed.

## 🔧 A cache file cannot be used

**Symptom:** a discovery run stops with a `CACHE_UNUSABLE` error that names a
file in the failure or success cache.

The file is damaged, was written by another version, or cannot be read or
written. Check the disk and the permissions. If the file itself is damaged,
delete that one file. In the failure cache, the run then evaluates its candidate
again. In the success cache, that one success is not tried again on later
creatures.

## 🔧 Setting NEAT_AI_LIB_PATH

If the library is not in a standard location, set the environment variable:

```bash
export NEAT_AI_LIB_PATH="/absolute/path/to/libneat_ai.dylib"
```

This can point to either the library file or the directory containing it. The
program `neat_ai` has to be in the same directory, or in a `bin` directory
beside it.

**Resolution order** (the first match wins):

1. `NEAT_AI_LIB_PATH` environment variable
2. `~/.cargo/lib/`
3. `target/release/` in the working directory
4. `target/release/` in the NEAT-AI checkout that the code runs from

**Library names by platform:**

| Platform | Library Name       |
| -------- | ------------------ |
| macOS    | `libneat_ai.dylib` |
| Linux    | `libneat_ai.so`    |
| Windows  | `libneat_ai.dll`   |

## ⚠️ Architecture mismatch errors (arm64 vs x86)

**Symptoms:**

- Segmentation fault ("Killed: 9") when loading the library.
- Library file exists but cannot be loaded.
- Silent initialisation failure.

**Diagnosis:**

```bash
# macOS: check architecture and dependencies
file ~/.cargo/lib/libneat_ai.dylib
otool -L ~/.cargo/lib/libneat_ai.dylib

# Linux: check architecture and dependencies
file /path/to/libneat_ai.so
ldd /path/to/libneat_ai.so
```

**Solutions:**

- Rebuild the library on the target machine. The installer skips a version that
  is already there, so delete its stamp first:
  ```bash
  cd NEAT-AI && rm -f ~/.cargo/lib/.neat_ai.version && ./scripts/runlib.sh
  ```
- Ensure `rustup` targets match your system architecture.
- Use the verification script:
  ```bash
  deno run --allow-env --allow-ffi --allow-read scripts/check_discovery.ts
  ```

## 💡 Discovery is always optional

Discovery tests skip gracefully when the Rust library is not available — no
environment variable is required. A host with no Graphics Processing Unit (GPU)
adapter is equally non-fatal to evolution, but it does mean the analysis phase
produces nothing — see [No GPU detected](#-no-gpu-detected).

> [!NOTE]
> If you want to disable discovery during training, set
> `discoverySampleRate: -1` in your configuration instead.

## 🔐 FFI permission denied

**Symptom:** `FFI permission denied for discovery library`

**Solution:** Run with the `--allow-ffi` flag:

```bash
deno run --allow-ffi --allow-read --allow-env your_script.ts
```

## 🖥️ No GPU detected

**Symptom:**
`⚠️  No GPU detected (<reason>). Discovery analysis is GPU-only, so it will yield no proposals on this worker; evolution continues.`
followed, once discovery runs, by
`Rust synapse analysis unavailable (Rust synapse/neuron analysis unavailable (GPU adapter not available)) for focus neuron(s): …`

The library loaded but no usable GPU was found. (If the probe was switched off
with `NEAT_AI_DISCOVERY_GPU=off`, it never runs: you see a `GPU disabled: …`
line instead. See
[Turning the GPU off on a CPU-only host](../GPU_ACCELERATION.md#-turning-the-gpu-off-on-a-cpu-only-host).)
This is **not fatal to evolution** — mutation, breeding, training and scoring
all continue — but it **is fatal to discovery proposals**: the analysis kernels
are GPU-only, so `analyzeParallel()` refuses the call and that pass produces no
candidates.

The GPU probe does not gate discovery _enablement_ — `isRustDiscoveryEnabled()`
still returns `true`, so recording still runs — which is why the effect shows up
as repeated "analysis unavailable" warnings and zero proposals rather than a
clean skip.

To fix it, provision a GPU adapter: the Rust extension uses `wgpu` to negotiate
Metal (macOS), Vulkan (Linux), or DirectX 12 (Windows). On macOS ensure Metal is
available; on headless Linux ensure Vulkan drivers are installed. If the host
will never have a GPU, disable discovery with `discoverySampleRate: -1` to avoid
paying the recording cost for nothing. See
[`../GPU_ACCELERATION.md`](../GPU_ACCELERATION.md) for backend selection
details.

## 🔬 Discovery not finding improvements

**Symptom:** Discovery runs complete but no structural improvements are applied
to the population.

```mermaid
flowchart TD
    classDef problem fill:#c0392b,stroke:#922b21,color:#fff
    classDef question fill:#1a6fa8,stroke:#154c78,color:#fff
    classDef action fill:#1e8449,stroke:#196f3d,color:#fff
    classDef check fill:#d68910,stroke:#b7770d,color:#fff

    A["🔬 Discovery not finding\nimprovements"]:::problem
    B{"Is discovery\nenabled?"}:::question
    C["✅ discoverySampleRate is -1\nSet to 0.2 (default)"]:::action
    D{"Is the Rust discovery\nlibrary loaded?"}:::question
    E["⚠️ See earlier sections\nin this doc"]:::action
    F["⏱️ Check timeout settings\n(Step 1)"]:::check
    G["📏 Check costOfGrowth\n(Step 2)"]:::check
    H["🎯 Check minimum candidates\n(Step 3)"]:::check
    I["📊 Check dataset\nrepresentativeness (Step 4)"]:::check

    A --> B
    B -- "NO" --> C
    B -- "YES" --> D
    D -- "NO" --> E
    D -- "YES" --> F & G & H & I
```

**Step 1 — Check timeout settings:**

Discovery has two phases — recording and analysis. If either times out too
early, the analysis may not produce useful candidates.

```typescript
discoveryRecordTimeOutMinutes: 10,  // More time for recording (default: 5)
discoveryAnalysisTimeoutMinutes: 20, // More time for analysis (default: 10)
discoverySampleRate: 0.3,            // Sample more data (default: 0.2)
```

Also check the replay timeout if caching is enabled:

```typescript
discoveryReplayTimeoutMinutes: 10,  // More time for replay (default: 5)
discoveryReplayMinTimeMinutes: 0.5, // Lower min-time threshold (default: 1)
```

**Step 2 — Check `costOfGrowth`:**

A high `costOfGrowth` penalises structural changes, meaning discovery candidates
that add neurons or synapses may be rejected because their complexity penalty
outweighs the fitness gain.

```typescript
costOfGrowth: 0.00000001, // Lower penalty (default: 0.0000001)
```

**Step 3 — Check minimum candidates per category:**

Ensure discovery produces enough candidates in each category:

```typescript
discoveryMinCandidatesPerCategory: {
  addNeurons: 2,      // Default: 1
  addSynapses: 2,     // Default: 1
  changeSquash: 2,    // Default: 1
  removeLowImpact: 5, // Default: 3
}
```

Increase `discoveryMaxNeurons` to analyse more neurons per iteration:

```typescript
discoveryMaxNeurons: 10, // Default: 6
```

**Step 4 — Check dataset representativeness:**

Discovery analyses error patterns in the training data. If the dataset is too
small, too noisy, or not representative of the problem domain:

- **Increase `discoverySampleRate`** to give the analyser more data:
  ```typescript
  discoverySampleRate: 0.5, // 50% of records (default: 0.2)
  ```
- **Increase `discoveryBatchSize`** for more observations per batch:
  ```typescript
  discoveryBatchSize: 256, // Default: 128
  ```
- Ensure your training dataset adequately covers the input space — discovery
  cannot find structural improvements if the data does not expose the weaknesses
  in the current network topology

## See also

- [Discovery cluster guide](../DISCOVERY_GUIDE.md) for the end-to-end discovery
  workflow.
- [Discovery architecture](../DISCOVERY_ARCHITECTURE.md) for FFI internals.
- [Memory troubleshooting](MEMORY.md) for discovery-specific memory tuning.
- [GPU acceleration](../GPU_ACCELERATION.md) for backend selection details.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
