/** Allocation-light transport to the canonical duplicate-synapse key tracker. */
import { WasmError } from "@errors/WasmError.ts";
import {
  type DuplicateSynapsesIndexedFn,
  getDuplicateSynapsesIndexedFn,
} from "@wasm/WasmModuleLoader.ts";

export function hasDuplicateSynapsesIndexed(
  from: Uint32Array,
  to: Uint32Array,
  roles: Uint8Array,
  ifTargets: Uint32Array,
  preflight: DuplicateSynapsesIndexedFn | null =
    getDuplicateSynapsesIndexedFn(),
): boolean {
  if (!preflight) {
    throw new WasmError(
      "WASM has_duplicate_synapses_indexed is unavailable",
      "MODULE_NOT_LOADED",
    );
  }
  try {
    const result = preflight(from, to, roles, ifTargets);
    if (typeof result !== "boolean") {
      throw new WasmError(
        "Invalid duplicate preflight response",
        "INVALID_REQUEST",
      );
    }
    return result;
  } catch (cause) {
    if (cause instanceof WasmError) throw cause;
    throw new WasmError(
      `Core duplicate preflight refused: ${String(cause)}`,
      "INVALID_REQUEST",
      {
        cause: cause instanceof Error ? cause : new Error(String(cause)),
      },
    );
  }
}
