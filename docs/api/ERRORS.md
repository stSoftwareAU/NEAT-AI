# ⚠️ Errors and validation

Typed errors thrown by NEAT-AI's public API (Application Programming Interface),
and the validation patterns the library expects callers to follow.

> **Acronyms:** API (Application Programming Interface), CRISPR (Clustered
> Regularly Interspaced Short Palindromic Repeats), DNA (Deoxyribonucleic Acid),
> JSON (JavaScript Object Notation).

## 📦 Exports documented here

- `CrisprError`, `CrisprErrorCode`
- `BreedExhaustionError`, `BreedExhaustionReason`
- `DatasetError`, `DatasetErrorReason`
- `WasmError`, `WasmErrorReason`
- `ValidationError` (internal — thrown by creature validation but not
  re-exported from `mod.ts`; documented here so callers know what to catch)
- `RepairError`, `RepairErrorReason` (internal — thrown by the load-time repair
  path when it refuses its own result)

## 🧬 CrisprError

```typescript
import { CrisprError } from "@stsoftware/neat-ai";
import type { CrisprErrorCode } from "@stsoftware/neat-ai";

try {
  validateDNA(dna);
} catch (err) {
  if (err instanceof CrisprError) {
    console.error(err.code, err.message);
  }
}
```

`CrisprError.code` is one of the `CrisprErrorCode` values (e.g.
`"INVALID_DNA"`). Thrown by `validateDNA()` and by the internal CRISPR
(Clustered Regularly Interspaced Short Palindromic Repeats) cleavage pipeline.

## 🍼 BreedExhaustionError

```typescript
import { BreedExhaustionError } from "@stsoftware/neat-ai";
import type { BreedExhaustionReason } from "@stsoftware/neat-ai";
```

Thrown by the breeding pipeline when no viable child can be produced after the
configured retry budget. `BreedExhaustionReason` enumerates the underlying
causes (e.g. all candidate parents excluded, every attempted topology rejected
by validation).

## 🗂️ DatasetError

```typescript
import { DatasetError } from "@stsoftware/neat-ai";
import type { DatasetErrorReason } from "@stsoftware/neat-ai";

try {
  await creature.evaluateDir(dataDir, cost, false);
} catch (err) {
  if (err instanceof DatasetError) {
    // err.path names the missing file/directory; err.reason discriminates.
    console.error(err.reason, err.path, err.message);
  }
}
```

Thrown when a dataset cannot be used: it vanishes mid-run, cannot be read or is
malformed. The typical case is a directory or a `.bin` file deleted out from
under a running discovery (e.g. a background disk-cleanup sweep `rm -rf`s
`.trainData-binary/` while an iteration holds hundreds of files open). Rather
than letting the missing data propagate into scoring and surface as a misleading
`AssertionError: Error is not finite: Infinity`, the dataset I/O boundaries fail
loud with a `DatasetError` that names the offending path. `DatasetError.reason`
is one of the `DatasetErrorReason` values:

- `"DIRECTORY_MISSING"` — the dataset directory itself is gone.
- `"FILE_MISSING"` — a `.bin` file disappeared between listing and reading it.
- `"UNREADABLE"` — the dataset directory is there but cannot be read (e.g.
  permission denied), or a `.bin` file in it cannot be sized for a reason other
  than vanishing; `path` names whichever it was. Thrown by training.
- `"NO_DATA_FILES"` — the directory exists but holds no `.bin` training files.
- `"CORRUPT_DATA"` — the data is there but malformed, e.g. a `.bin` file that is
  not a whole number of records. No other scoring backend is tried.
- `"CORRUPT_PROVENANCE"` — the corpus `manifest.json` cannot be read as a
  provenance record, or its record counts contradict its stated sample rate.

`DatasetError.path` carries the file or directory path that could not be read,
so operators debug the real fault (the dataset) rather than a numeric-stability
assertion.

## ⚙️ WasmError

```typescript
import { corePruneNeuron, WasmError } from "@stsoftware/neat-ai";
import type { WasmErrorReason } from "@stsoftware/neat-ai";

try {
  corePruneNeuron(exported, hiddenUuid, { meanActivation: 0.37 });
} catch (err) {
  if (err instanceof WasmError) {
    const reason: WasmErrorReason = err.reason;
    console.error(reason, err.message);
  }
}
```

Thrown by operations that live only in NEAT-AI-core's WASM bundle, such as
`corePruneNeuron`. There is no TypeScript fallback: a missing or unusable bundle
fails fast rather than degrading. `WasmError.reason` is one of the
`WasmErrorReason` values:

- `"COMPILATION_FAILED"` — the WASM module could not be compiled.
- `"ACTIVATION_FAILED"` — an activation or scoring call failed inside WASM.
- `"MODULE_NOT_LOADED"` — the WASM bundle is unavailable; run `./build.sh`.
- `"INVALID_REQUEST"` — the request was unusable (for example a non-finite
  statistic) or core returned a malformed answer.

A refusal such as `PROTECTED_NEURON` from `corePruneNeuron` is a returned value,
not a `WasmError`. See
[Compute / WASM](COMPUTE.md#️-compensated-neuron-pruning-core-bridge).

## 🔒 ValidationError

`ValidationError` is **not** re-exported from `mod.ts`, but
`Creature.fromJSON(..., true)` and other validation paths throw it. Its shape is
documented here so callers can `catch` it without importing internal modules.

```typescript
type ValidationErrorName =
  | "OTHER"
  | "NEURON_ORDER" // Constant/hidden neurons out of topological order
  | "NO_OUTWARD_CONNECTIONS" // Neuron has no outgoing synapses
  | "NO_INWARD_CONNECTIONS" // Neuron has no incoming synapses
  | "IF_CONDITIONS" // IF neuron validation failed
  | "RECURSIVE_SYNAPSE" // Backward connection in forward-only mode
  | "SELF_CONNECTION" // Self-loop in forward-only mode
  | "DUPLICATE_SYNAPSE" // Repeated synapse between the same endpoints
  | "MEMETIC"; // Memetic (origin) tracking error

class ValidationError extends Error {
  // `name` is always the fixed literal "ValidationError".
  override readonly name = "ValidationError";
  // The failure code lives here — branch on `reason`, not `name`.
  readonly reason: ValidationErrorName;
  // Index into `creature.neurons` of the neuron the rule named, when it named
  // one (Issue #3848). Only meaningful against the creature the error came
  // from, and only until that creature's neuron array is edited.
  readonly neuronIndex?: number;
  constructor(
    message: string,
    reason: ValidationErrorName,
    neuronIndex?: number,
  );
}
```

> [!IMPORTANT]
> `ValidationError.name` is **always** the literal string `"ValidationError"`,
> not the failure code. The discriminant is the separate `reason` field. Branch
> on `error.reason === "RECURSIVE_SYNAPSE"` (guarded by an
> `error.name === "ValidationError"` check or an `instanceof` test). Matching a
> failure code against `error.name` (e.g. `error.name === "<REASON>"`) can
> **never** be true and silently lets the error escape unhandled.

<!-- -->

> [!WARNING]
> Always pass `validate: true` to `Creature.fromJSON()` when loading untrusted
> or user-supplied creature data. Skipping validation may result in silent
> failures or corrupt network behaviour during evolution.

## 🛠️ RepairError

`RepairError` is **not** re-exported from `mod.ts`. It is thrown by the
load-time repair path — `Upgrade.correct()` and `Creature.fromPersistedJSON()` —
when a repair would have handed back a creature worse than the one it was given
(Issue #3848). See [the repair contract](../REPAIR_CONTRACT.md) for the full
design.

```typescript
type RepairErrorReason =
  | "ROLE_REWIRING" // Role-typed structure moved on an `IF` no rule named
  | "BEHAVIOUR_LOST"; // Finite outputs the creature used to produce were lost

class RepairError extends Error {
  override readonly name = "RepairError";
  readonly reason: RepairErrorReason;
  constructor(
    message: string,
    reason: RepairErrorReason,
    options?: ErrorOptions,
  );
}
```

Both refusals mean the repair failed, not that the creature is beyond saving:
the genome is still exactly as it arrived on disk, and the fault lies with
whatever produced an invalid creature. Chase it upstream from the `🚨` line the
repair emitted rather than retrying the load.

## 🛡️ Error handling patterns

```typescript
import { Creature } from "@stsoftware/neat-ai";

try {
  const creature = Creature.fromJSON(jsonData, true); // validate = true
} catch (error) {
  // ValidationError is not re-exported — match by name + shape. The failure
  // code lives in `reason`; `name` is always the literal "ValidationError".
  if (
    error instanceof Error &&
    error.name === "ValidationError" &&
    (error as { reason?: string }).reason === "RECURSIVE_SYNAPSE"
  ) {
    console.error("Network has backward connections in forward-only mode");
  }
  throw error;
}
```

For programmatic discrimination of CRISPR, breeding, vanished-dataset, and WASM
failures, prefer `instanceof CrisprError`, `instanceof BreedExhaustionError`,
`instanceof DatasetError`, and `instanceof WasmError` respectively — all four
classes are stable public exports.

---

## 🔗 Related topics

- [Creature](CREATURE.md) — `Creature.fromJSON()`, the main caller of
  validation.
- [Evolution API](EVOLUTION.md) — breeding paths that throw
  `BreedExhaustionError`.
- [`docs/CRISPR_GUIDE.md`](../CRISPR_GUIDE.md) — DNA conventions whose
  violations surface as `CrisprError`.
- [`docs/TROUBLESHOOTING.md`](../TROUBLESHOOTING.md) — common error signatures
  and remediation.

---

**Up to:** [`README.md`](../../README.md) (entry point) ·
[`docs/README.md`](../README.md) (topic index).
