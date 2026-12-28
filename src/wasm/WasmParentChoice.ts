/**
 * The bridge to NEAT-AI-core's choice of parents (Issue #4480).
 *
 * Only numbers cross: a candidate is its position in the caller's list. There is
 * no TypeScript fallback, so a missing bundle throws a {@link WasmError}, and so
 * does a request core refuses. What a callback throws comes back as it was.
 */
import { WasmError } from "@errors/WasmError.ts";
import {
  getParentChoiceFns,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";

/** Answers the next random number, from 0 up to but not including 1. */
export type Random = () => number;
/** Answers how alike the candidate at a position and the mother are. */
export type CompatibilityOf = (position: number) => number;

/** Core's `FitnessRanking`: candidates ranked once, best first. */
export interface CoreFitnessRanking {
  order(): Uint32Array;
  total(): number;
  min(): number;
  // deno-lint-ignore camelcase
  adjusted_total(): number;
  power(power: number, random: Random): number;
  // deno-lint-ignore camelcase
  fitness_proportionate(random: Random): number;
  tournament(size: number, probability: number, random: Random): number;
}

/** Core's exports, by its own names. `NaN` stands for no score or no answer. */
export interface ParentChoiceFns {
  FitnessRanking: new (scores: Float64Array) => CoreFitnessRanking;
  // deno-lint-ignore camelcase
  tournament_size(
    population: number,
    minSize?: number,
    exponent?: number,
    capFraction?: number,
  ): number;
  // deno-lint-ignore camelcase
  shared_fitness(scores: Float64Array, species: Int32Array): Float64Array;
  // deno-lint-ignore camelcase
  group_relative_advantages(
    scores: Float64Array,
    species: Int32Array,
    centredRank: boolean,
    minCohortSize?: number,
    eps?: number,
    clip?: number,
  ): Float64Array;
  // deno-lint-ignore camelcase
  soft_compatibility_gate(
    count: number,
    power: number,
    maxDraws: number,
    random: Random,
    compatibility: CompatibilityOf,
  ): number;
  // deno-lint-ignore camelcase
  most_diverse(count: number, compatibility: CompatibilityOf): number;
}

/**
 * Ask core.
 *
 * @throws {WasmError} When core cannot be reached, or refuses the request.
 */
export function coreParentChoice<T>(
  ask: (core: ParentChoiceFns) => T,
  core: ParentChoiceFns | null = getParentChoiceFns(),
  loadError: Error | null = getWasmLoadError(),
): T {
  if (!core) {
    throw new WasmError(
      "NEAT-AI-core's choice of parents is unavailable — the WASM bundle did " +
        "not load. Run ./build.sh to sync it.",
      "MODULE_NOT_LOADED",
      loadError ? { cause: loadError } : undefined,
    );
  }
  try {
    return ask(core);
  } catch (cause) {
    // Core refuses with a string. Anything else is a callback's own error.
    if (typeof cause !== "string") throw cause;
    throw new WasmError(`no parent chosen: ${cause}`, "INVALID_REQUEST", {
      cause,
    });
  }
}
