/**
 * The bridge to NEAT-AI-core's `genetic_compatibility`: how alike two parents are
 * (Issue #4477).
 *
 * It owns the wire shape and nothing else. There is no TypeScript fallback, so a
 * missing bundle, or an answer that is not a number, throws a {@link WasmError}.
 */
import { WasmError } from "@errors/WasmError.ts";
import {
  type GeneticCompatibilityFn,
  getGeneticCompatibilityFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";

/**
 * How alike two parents are, from 0 to 1, by the wire UUIDs of their hidden
 * neurons.
 *
 * @throws {WasmError} When core cannot be reached, or refuses the request.
 */
export function coreGeneticCompatibility(
  mother: Iterable<string>,
  father: Iterable<string>,
  compatibilityFn: GeneticCompatibilityFn | null = getGeneticCompatibilityFn(),
  loadError: Error | null = getWasmLoadError(),
): number {
  if (!compatibilityFn) {
    throw new WasmError(
      "NEAT-AI-core genetic_compatibility is unavailable — the WASM bundle did " +
        "not load. Run ./build.sh to sync it.",
      "MODULE_NOT_LOADED",
      loadError ? { cause: loadError } : undefined,
    );
  }
  let answer: unknown;
  try {
    answer = compatibilityFn(
      JSON.stringify([...mother]),
      JSON.stringify([...father]),
    );
  } catch (cause) {
    throw new WasmError(
      `genetic_compatibility refused ${cause}`,
      "INVALID_REQUEST",
      { cause },
    );
  }
  if (typeof answer !== "number" || !(answer >= 0 && answer <= 1)) {
    throw new WasmError(
      `genetic_compatibility sent no share from 0 to 1: ${answer}`,
      "INVALID_REQUEST",
    );
  }
  return answer;
}
