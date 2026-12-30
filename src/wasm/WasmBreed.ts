/**
 * The bridge to NEAT-AI-core's `breed`: the child of two parents, with the
 * random numbers and the new UUIDs from here (Issue #4479).
 *
 * It owns the wire shape and nothing else. Core pairs the parents' neurons,
 * crosses them, repairs the child and validates it. There is no TypeScript
 * fallback, so a missing bundle, or an answer in another shape, throws a
 * {@link WasmError}.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { WasmError } from "@errors/WasmError.ts";
import {
  type BreedFn,
  getBreedFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";
import {
  asRecord,
  callRewrite,
  describe,
  type PruneRefusal,
} from "@wasm/WasmPruneShared.ts";

/** A creature with most of its synapses as numbers, which core reads faster. */
export interface NumberedCreature {
  /** Neurons go by UUID, and need no integer id. */
  creature: CreatureExport;
  /**
   * Four numbers for each synapse that `creature` does not list: from, to,
   * weight and role ({@link synapseRoleRank}). An end is a neuron's position,
   * the inputs first. A tagged or frozen synapse has to be in `creature`.
   */
  synapses: Float64Array;
}

export interface CoreBreedRequest {
  mother: NumberedCreature;
  father: NumberedCreature;
  /** With it, a child that inherits no memetic record remembers the mother. */
  motherScore?: number;
  options: {
    geneticCompatibilityThreshold?: number;
    interSpeciesCrossoverThreshold?: number;
    /** Absent: as either parent is. */
    forwardOnly?: boolean;
  };
}

export interface CoreChild {
  ok: true;
  /** Absent when the parents have no child this time. */
  child?: NumberedCreature;
}

/**
 * Cross two parents.
 *
 * @returns The child, or why core refused the parents.
 * @throws {WasmError} When core cannot be reached, or cannot read the request.
 */
export function coreBreed(
  { mother, father, motherScore, options }: CoreBreedRequest,
  random: () => number,
  uuid: () => string,
  breedFn: BreedFn | null = getBreedFn(),
  loadError: Error | null = getWasmLoadError(),
): CoreChild | PruneRefusal {
  let synapses: Float64Array = new Float64Array();
  return callRewrite<CoreChild>(
    "breed",
    "a child",
    breedFn && ((request) => {
      const answer = breedFn(
        request,
        mother.synapses,
        father.synapses,
        random,
        uuid,
      );
      const json = answer.json;
      synapses = answer.synapses();
      return json;
    }),
    loadError,
    () => ({
      mother: mother.creature,
      father: father.creature,
      motherScore,
      options,
    }),
    ({ creature }, { answer }) => {
      if (creature === undefined) return { ok: true };
      if (!asRecord(creature)) {
        throw new WasmError(
          `breed sent no child: ${describe(answer)}`,
          "INVALID_REQUEST",
        );
      }
      return {
        ok: true,
        child: { creature: creature as CreatureExport, synapses },
      };
    },
  );
}
