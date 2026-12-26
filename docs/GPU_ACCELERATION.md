# 🖥️ GPU Acceleration for Discovery

> **TL;DR** — Discovery's synapse/neuron analysis runs **only** on a Graphics
> Processing Unit (GPU), via the cross-platform `wgpu` abstraction. `wgpu`
> selects Metal on macOS, Vulkan on Linux, and DirectX 12 (DX12) on Windows.
> **There is no Central Processing Unit (CPU) fallback for analysis:** on a host
> with no compatible GPU adapter, `analyzeParallel()` returns a failure and
> discovery produces no proposals — evolution itself carries on unaffected. The
> analysis is part of the **Discovery Foreign Function Interface (FFI)** surface
> — see [DISCOVERY_GUIDE.md](./DISCOVERY_GUIDE.md) for the end-to-end workflow.
> Acronyms used here: **GPU** (Graphics Processing Unit), **CPU** (Central
> Processing Unit), **FFI** (Foreign Function Interface), **WGSL** (WebGPU
> Shading Language), **DX12** (Microsoft DirectX 12), **API** (Application
> Programming Interface).

## 🔗 Sibling docs

- **Compute / WASM cluster**:
  [ACTIVATION_FUNCTIONS.md](./ACTIVATION_FUNCTIONS.md) ·
  [BACKPROP_ELASTICITY.md](./BACKPROP_ELASTICITY.md) ·
  [WASM_RESIDENT_TOPOLOGY.md](./WASM_RESIDENT_TOPOLOGY.md).
- **Discovery / FFI cluster**: [DISCOVERY_GUIDE.md](./DISCOVERY_GUIDE.md) ·
  [DISCOVERY_ARCHITECTURE.md](./DISCOVERY_ARCHITECTURE.md) ·
  [DISCOVERY_DIR.md](./DISCOVERY_DIR.md). GPU acceleration is part of the Rust
  Discovery FFI surface — this document explains the compute layer underneath
  those guides.
- [docs/README.md](./README.md) — full topic index.

## 🔍 Overview

The NEAT-AI Discovery Rust library runs its structural analysis on the GPU via
the [`wgpu`](https://wgpu.rs/) crate. The wgpu abstraction layer automatically
selects the best available GPU backend for the current platform:

- **macOS**: Metal
- **Linux**: Vulkan
- **Windows**: DX12

> [!IMPORTANT]
> **A GPU adapter is required for discovery analysis.** The Rust crate
> hard-requires a GPU for synapse/neuron analysis; it has no CPU implementation
> of those kernels. On a host with no compatible adapter, `analyzeParallel()`
> refuses the call with
> `Rust synapse/neuron analysis unavailable (GPU adapter not available)` and
> discovery contributes **no proposals** for that pass. Evolution — mutation,
> breeding, training, scoring — is unaffected and continues normally.

### 🧭 Backend Compatibility Matrix

The table below mirrors the backends advertised by the
[NEAT-AI-Discovery](https://github.com/stSoftwareAU/NEAT-AI-Discovery) README
and the `getGpuBackendInfo()` runtime probe.

| Backend  | Platform                         | Selected by `wgpu` when           | Status                            |
| :------- | :------------------------------- | :-------------------------------- | :-------------------------------- |
| Metal    | macOS (Apple Silicon, Intel)     | Default on macOS                  | ✅ Supported (primary dev target) |
| Vulkan   | Linux (most distros)             | Default on Linux                  | ✅ Supported                      |
| DX12     | Windows 10/11                    | Default on Windows                | ✅ Supported                      |
| Gl       | Cross-platform (OpenGL fallback) | When no native API is usable      | ⚠️ Last-resort fallback           |
| _(none)_ | All                              | No compatible GPU adapter present | ❌ Analysis is skipped, not run   |

> [!NOTE]
> The set of backends is determined entirely by the `wgpu` crate version pinned
> in NEAT-AI-Discovery — there is no platform-specific code in this repository.
> `getGpuBackendInfo()` reports the actual selection at runtime.

<!-- -->

> [!NOTE]
> Backend selection is automatic and requires no platform-specific
> configuration. The `wgpu` abstraction handles it. Use `getGpuBackendInfo()` to
> check which backend was selected — or why none was.

### 🛤️ Discovery → GPU Pipeline

```mermaid
flowchart LR
    NEAT[NEAT-AI<br/>TypeScript] --> Guard{GPU adapter<br/>available?}
    Guard -->|no| Skip[analyzeParallel returns failure<br/>no proposals this pass]
    Guard -->|yes| Rust[NEAT-AI-Discovery<br/>Rust library]
    Rust -->|wgpu adapter| Pick{wgpu backend<br/>selection}
    Pick -->|macOS| Metal[Metal compute shaders]
    Pick -->|Linux| Vulkan[Vulkan compute shaders]
    Pick -->|Windows| DX12[DX12 compute shaders]
    Metal & Vulkan & DX12 -->|WGSL kernels| Results[Helpful / harmful synapse<br/>+ neuron stats]
    Results -->|synapse.gpuUsed / neuron.gpuUsed| NEAT
    Skip -->|warning logged| NEAT
```

## ⚡ Current GPU Implementation

### ✅ What's Already GPU-Accelerated

1. **Synapse Analysis** - Both helpful and harmful synapse evaluation use GPU
   compute shaders
2. **Neuron Analysis** - The helpful statistics calculation uses GPU, though
   activation function evaluation still runs on CPU

### 🧰 GPU Technology Stack

- **wgpu** - Cross-platform GPU abstraction layer
- **Metal** - Apple's GPU API (selected automatically on macOS)
- **Vulkan** - Cross-platform GPU API (selected automatically on Linux)
- **DX12** - Microsoft's GPU API (selected automatically on Windows)
- **Compute Shaders** - WGSL shaders for parallel processing

### 🌐 Cross-Platform Backend Selection

The wgpu library automatically selects the best available backend. No
platform-specific code and no configuration are needed in the TypeScript layer —
use `getGpuBackendInfo()` to query which backend was selected:

```typescript
import { getGpuBackendInfo } from "@stsoftware/neat-ai";

const info = await getGpuBackendInfo();
if (info.available) {
  console.log(`GPU: ${info.backendName} (${info.adapterName})`);
} else {
  console.warn(
    `No GPU adapter (${info.reason}) — discovery analysis is skipped`,
  );
}
```

## 🔎 Verifying GPU Usage

### Method 1: Check Logs

When discovery runs with logging enabled, you'll see messages like:

```
✅ GPU acceleration enabled via Metal (Apple M1 Pro).
Rust synapse analysis using GPU (X helpful, Y harmful candidates)
Rust neuron analysis using GPU (Z candidates)
```

On a host with no adapter you instead get a warning naming the refusal, once per
analysis scope, and that pass yields no candidates:

```
Rust synapse analysis unavailable (Rust synapse/neuron analysis unavailable (GPU adapter not available)) for focus neuron(s): …
Rust neuron analysis unavailable (Rust synapse/neuron analysis unavailable (GPU adapter not available)) for focus neuron(s): …
```

### Method 2: Query Backend Info

`getGpuBackendInfo()` is asynchronous and exported from the package entry point.
Await it so the native GPU probe leaves the calling event loop available. It
reports an unavailable reason — without the Rust library, without `--allow-ffi`,
or with `NEAT_AI_DISCOVERY_GPU=off`, it reports `{ available: false, reason }`
(the last naming the variable):

```typescript
import { getGpuBackendInfo, type GpuBackendInfo } from "@stsoftware/neat-ai";

const info: GpuBackendInfo = await getGpuBackendInfo();
// info.available: boolean
// info.backendName: "Metal" | "Vulkan" | "Dx12" | "Gl" | undefined
// info.adapterName: e.g. "Apple M1 Pro" | undefined
// info.reason: string (when unavailable) | undefined
```

### Method 3: Check Return Values

`analyzeParallel()` (`RustDiscoveryOperations.ts`) is the analysis entry point.
It is asynchronous and returns a Promise, so await it before converting the
result. It reports GPU usage on the **nested** synapse and neuron branches of
the converted result, not at the top level:

```typescript
const converted = convertParallelAnalysisResult(await analyzeParallel(input));
console.info(
  `synapse GPU: ${converted.synapse?.gpuUsed}, neuron GPU: ${converted.neuron?.gpuUsed}`,
);
```

Both entry points are internal to
`src/architecture/ErrorGuidedStructuralEvolution/` — library consumers observe
the same outcome through discovery's own logging (Method 1) and the backend
probe (Method 2).

## 📊 Performance Considerations

### ⚡ GPU Utilisation Improvements (2 Jan 2025)

The code now batches multiple GPU operations together to improve utilisation:

- **Batched Evaluation**: Multiple synapse evaluations are collected and
  submitted together in batches of 32
- **Better GPU Saturation**: Instead of submitting one operation at a time and
  waiting, multiple operations are queued before waiting
- **Reduced Idle Time**: GPU spends less time waiting for CPU to prepare the
  next operation

### 🐢 Why It Might Still Be Slow

Even with GPU acceleration, discovery can be CPU-bound due to:

1. **Data I/O** - Reading Parquet files and preparing data for GPU
2. **Neuron Analysis** - Activation function evaluation (GELU, ELU, SELU, etc.)
   still runs on CPU
3. **Memory Transfers** - Copying data between CPU and GPU memory
4. **Small Workloads** - GPU overhead may not be worth it for small datasets

### 🖥️ Current GPU Usage

The implementation uses GPU for:

- ✅ Helpful synapse statistics (batched parallel evaluation)
- ✅ Harmful synapse statistics (parallel evaluation)
- ❌ Neuron activation function evaluation (still CPU-bound)

### 🚀 Future Optimisation Opportunities

- Move activation function evaluation to GPU
- Batch harmful synapse evaluations as well
- Optimise memory transfers with buffer reuse
- Use async GPU execution to overlap CPU/GPU work

## 🚫 Turning the GPU off on a CPU-only host

Set `NEAT_AI_DISCOVERY_GPU` to turn Discovery's GPU probe and GPU-only analysis
off on a host with no usable GPU (Issue #4200). The value is trimmed and
case-insensitive:

| Value          | Effect                                                                                                                                       |
| :------------- | :------------------------------------------------------------------------------------------------------------------------------------------- |
| unset or empty | GPU allowed (the default)                                                                                                                    |
| `on`, `auto`   | GPU allowed                                                                                                                                  |
| `off`          | GPU disabled                                                                                                                                 |
| anything else  | Fails closed: treated as `off`, and the reason quotes the unrecognised value (first 32 chars). `1`, `true`, `yes`, `0` and `false` land here |

These are exactly the values NEAT-AI-Discovery's own parser accepts
(`parse_gpu_mode`), so the two sides never disagree: a value Discovery would
classify as invalid is already refused here, with a reason that names it.

NEAT-AI enforces this variable on its side of the FFI boundary, whatever
Discovery build is installed (a native guard exists from the pinned revision,
below). When the GPU is disabled, NEAT-AI never calls the library's
`check_gpu_available` or `analyze_parallel` symbols. Both create a Vulkan wgpu
instance, which loads the Mesa and LLVM driver libraries into the process; on a
CPU-only Linux host that load can abort the process with SIGABRT. The other
Discovery symbols (recording, reading and merging records, focus ranking,
library version, memory usage and cancel) never touch the GPU and are
unaffected.

With the GPU disabled, `getGpuBackendInfo()` reports
`{ available: false, reason }` with a reason naming `NEAT_AI_DISCOVERY_GPU`, and
every `analyze_parallel` pass is refused with a warning that names the variable.
The native synapse and neuron proposals are gone and evolution continues, as on
a host with no GPU adapter. The TypeScript squash and harmful-neuron analyses
over recorded activations never touch the GPU, so they can still propose squash
changes and neuron removals.

Teardown applies the same refusal to every worker, whatever the variable says.
Each `WorkerHandler` shares a two-cell `SharedArrayBuffer` latch with its worker
thread. The bounded evolve teardown flips it for every worker before it persists
the checkpoint, and `terminate()` flips it again. From then on the worker starts
no GPU probe, no native analysis pass and no fresh Discovery library load. The
worker reads the latch synchronously, so the refusal applies even while its
event loop is busy.

The latch lives in JavaScript, so it cannot reach into a native call already
dispatched. The parent opens a **process-owned GPU lifecycle**
(`open_gpu_process_lifecycle`) before dispatch and passes its id to the worker.
Every GPU probe and analysis runs in a separate, version-matched
`neat_ai_discovery` process. Direct callers use a short-lived process lifecycle
too. The evolution process never enters the GPU driver. Target-failure cooldown
history survives analysis passes within a worker's lifecycle. Direct calls use
separate lifecycles and do not share cooldown history between calls.

`beginTeardown()` calls `close_gpu_lifecycle` synchronously, rejecting new
registrations and terminating owned children before dispatching the bounded,
non-blocking `teardown_gpu_lifecycle` drain. The checkpoint is persisted before
waiting, and every worker shares one drain budget. A pending closure is not
reported as a confirmed process exit. When the drain times out, the worker is
marked unreclaimable and the native library remains mapped.

**Required Discovery ABI.** Rebuild and install both the library and its
matching executable using Discovery's `scripts/runlib.sh` from revision
`378974a11768dd0432fb08c5089fdd1c4e1f37f9` or later. The required symbols are
`open_gpu_process_lifecycle`, `close_gpu_lifecycle`, `teardown_gpu_lifecycle`,
`check_gpu_available_in_lifecycle` and `discovery_gpu_child_memory_usage_bytes`,
plus the `gpuLifecycleId` request field. The executable is resolved beside the
library or in the sibling `bin` directory used by Cargo's install layout. A
missing or incompatible binary fails closed and reports a diagnostic; there is
no fallback to in-process GPU initialisation. Non-GPU recording remains
available.

The native supervisor forwards memory-pressure cancellation to owned processes
and reports the existing cancellation flags. Child resident-memory samples are
added to host RSS for the native-budget guard. The guard samples while each
analysis pass is awaited (every second), so a pass whose children push combined
memory over the budget is cancelled and its result is dropped; a forcibly
cancelled child cannot return partial candidates.

The GPU-off refusal is checked against a real Discovery library by the
`Discovery GPU-off regression` workflow
(`.github/workflows/discovery-gpu-off.yml`). Except for verified Markdown-only
pull requests, it restores or builds a pinned NEAT-AI-Discovery commit and runs
`DiscoveryGpuOffProcess.ts`, `DiscoveryTeardownLatch.ts`,
`DiscoveryTeardownWorkerInit.ts` and `DiscoveryGpuPolicy.ts` under
`test/architecture/` with `NEAT_AI_DISCOVERY_REQUIRE_LIB=1`, so a missing
library fails the job.

Both this lane and `native-backprop.yml` run a shared Bash detector immediately
after checkout, before Deno/WASM setup. A successful, non-empty diff from the
verified PR merge base to its head skips setup, engine restore or build and
integration checks only when every changed path ends in `.md`. Rename detection
is disabled so both endpoints count. The jobs still report success; their
triggers remain unfiltered. Manual runs, empty diffs, missing revisions and
failed comparisons run the heavy steps, with comparison failures reported as
warnings. Coverage continues to test documentation changes.

`NEAT_SCORER_GPU` is a separate switch. It governs the out-of-process
`rust_scorer` and does not change `NEAT_AI_DISCOVERY_GPU`.

## 🔧 Troubleshooting

### ❌ GPU Not Being Used

If the logs report that analysis is unavailable:

1. **Check GPU Drivers**: Ensure Vulkan drivers are installed (Linux) or that
   Metal is supported (macOS)
2. **Check Permissions**: Some systems may require GPU access permissions
3. **Rebuild**: After updating Rust code, rebuild the library:
   ```bash
   cd NEAT-AI-Discovery
   cargo build --release
   ```
4. **Query Backend**: Use `getGpuBackendInfo()` to see the specific reason GPU
   is unavailable

> [!WARNING]
> Discovery analysis does **not** run without a GPU. A GPU-less host is not
> "slower discovery" — it is **no discovery proposals at all**, reported as a
> warning per pass. Provision a GPU, or accept that the discovery phase
> contributes nothing on that host and disable it with `discoverySampleRate: -1`
> to save the recording overhead.

### 🐌 Performance Issues

If GPU is active but still slow:

1. **Check Dataset Size**: GPU benefits increase with larger datasets
2. **Monitor GPU Usage**: Use Activity Monitor (macOS), `nvidia-smi` (Linux), or
   Task Manager (Windows) to verify GPU is being utilised
3. **Check Other Bottlenecks**: Parquet I/O, TypeScript processing, etc.

## ⚙️ Configuration

**There is almost nothing to configure.** GPU acceleration has no `NeatOptions`
key: backend selection is automatic, and a GPU adapter is mandatory for analysis
either way. The one switch is the `NEAT_AI_DISCOVERY_GPU` environment variable,
which turns the GPU off on a CPU-only host — see
[Turning the GPU off on a CPU-only host](#-turning-the-gpu-off-on-a-cpu-only-host).

### 🧩 About the internal `requireGpu` field

`requireGpu` is an optional field on `RustParallelAnalysisInput`
(`RustDiscoveryTypes.ts`) — the internal FFI payload. It is **not** user
configuration, and no production code sets it, so the guard in
`analyzeParallel()` is always armed. Two things worth knowing if you meet the
name in the source:

- Leaving it unset (the shipped behaviour) makes `analyzeParallel()` check the
  adapter first and return a graceful failure when there is none. The guard
  exists because the Rust library would otherwise `assert!`-panic the thread
  (Issue #2115).
- Setting it to `false` only bypasses that TypeScript guard. It does **not** buy
  a CPU path: the call reaches Rust, which still has no CPU kernels and returns
  a structured error with `errorKind: "gpu_permanent"` (Issue #2116). That
  snake_case spelling is the wire value — Discovery serialises its
  `DiscoveryErrorKind` enum with `rename_all = "snake_case"`, so the Rust
  variant name `GpuPermanent` never crosses the FFI boundary (Issue #3892). The
  known values are mirrored in `RUST_DISCOVERY_ERROR_KINDS`.

## 🔬 Technical Details

### 💻 GPU Compute Shaders

The GPU uses WGSL compute shaders:

1. **Helpful Synapse Shader** - Evaluates which synapses would help reduce error
2. **Harmful Synapse Shader** - Evaluates which existing synapses are harmful
3. **Activation Shader** - Evaluates neuron activation contributions
4. **ReLU Shader** - Specialised ReLU activation evaluation
5. **Bias Shader** - Evaluates bias adjustments

All use workgroup size of 256 threads for parallel processing.

### 🗂️ Memory Layout

Data is transferred to GPU as:

- `GpuHelpfulSample` - Activation and error pairs
- Results returned as `HelpfulContribution` or `HarmfulContribution`

## 📅 History

- **9 Aug 2026**: Documented the real behaviour (#3692) — discovery analysis is
  GPU-only, there is no CPU fallback, and `getGpuBackendInfo()` is exported from
  the package entry point so the probe samples above are runnable.
- **18 Mar 2026**: Cross-platform GPU support via wgpu abstraction (#1864).
  Automatic backend selection (Metal/Vulkan/DX12) and backend detection via
  `getGpuBackendInfo()`.
- **2 Jan 2025**: Initial GPU batching improvements for synapse evaluation.
- GPU acceleration is actively maintained as part of the NEAT-AI-Discovery Rust
  module.

---

**Up to:** [`README.md`](../README.md) (entry point) ·
[`docs/README.md`](README.md) (topic index).
