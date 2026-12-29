/**
 * The bridge to NEAT-AI-core's `father_renames`: the names a father takes from
 * his mother before crossover (Issue #4478).
 *
 * It owns the wire shape and nothing else. There is no TypeScript fallback, so a
 * missing bundle, or an answer in another shape, throws a {@link WasmError}.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { WasmError } from "@errors/WasmError.ts";
import {
  type FatherRenamesFn,
  getFatherRenamesFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";

/** What the match reads of a parent. Nothing else is worth sending. */
export interface AlignmentParent {
  input: number;
  /** Every neuron but the inputs. */
  neurons: Pick<CreatureExport["neurons"][number], "type" | "uuid">[];
  /**
   * Three numbers for each synapse: from, to and weight. An end is a neuron's
   * position, the inputs first and then `neurons`.
   */
  synapses: Float64Array;
}

function isPair(pair: unknown): pair is [string, string] {
  return Array.isArray(pair) && pair.length === 2 &&
    pair.every((name) => typeof name === "string");
}

/**
 * The mother's UUID for each father neuron that matches one of hers, keyed by
 * his.
 *
 * @throws {WasmError} When core cannot be reached, or refuses the request.
 */
export function coreFatherRenames(
  mother: AlignmentParent,
  father: AlignmentParent,
  locationThreshold: number,
  renamesFn: FatherRenamesFn | null = getFatherRenamesFn(),
  loadError: Error | null = getWasmLoadError(),
): Map<string, string> {
  if (!renamesFn) {
    throw new WasmError(
      "NEAT-AI-core father_renames is unavailable — the WASM bundle did not " +
        "load. Run ./build.sh to sync it.",
      "MODULE_NOT_LOADED",
      loadError ? { cause: loadError } : undefined,
    );
  }
  let answer: unknown;
  try {
    answer = JSON.parse(renamesFn(
      JSON.stringify({ input: mother.input, neurons: mother.neurons }),
      mother.synapses,
      JSON.stringify({ input: father.input, neurons: father.neurons }),
      father.synapses,
      locationThreshold,
    ));
  } catch (cause) {
    throw new WasmError(`father_renames refused ${cause}`, "INVALID_REQUEST", {
      cause,
    });
  }
  if (!Array.isArray(answer) || !answer.every(isPair)) {
    throw new WasmError(
      "father_renames sent no list of name pairs",
      "INVALID_REQUEST",
    );
  }
  return new Map(answer);
}
