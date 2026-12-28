/**
 * The bridge to NEAT-AI-core's `mutate_creature`: one random change to a
 * creature, with the random numbers from here (Issue #4453).
 *
 * It owns the wire shape and nothing else. Core chooses the place to change,
 * makes the change and tidies up after it. There is no TypeScript fallback, so
 * a missing bundle, or an answer that is not one, throws a {@link WasmError}.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { WasmError } from "@errors/WasmError.ts";
import {
  getMutateCreatureFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";
import { asRecord, callRewrite, describe } from "@wasm/WasmPruneShared.ts";

/**
 * The core operators used here, by their `Mutation` names. Core also has a
 * `SUB_BACK_CONN`, left out because it picks forward connections (Issue #4464).
 */
export type CoreMutationName = "SUB_SELF_CONN";

export interface CoreMutationRequest {
  operator: CoreMutationName;
  creature: CreatureExport;
  /** Wire UUIDs of the neurons in focus. Absent is the whole creature. */
  focus?: string[];
}

export interface CoreMutation {
  creature: CreatureExport;
  /** Wire UUID of the neuron changed. Absent when the change removed it. */
  site?: string;
}

/** Answers a number in `[0, 1)`. */
export type RandomSource = () => number;

/**
 * Make one change.
 *
 * @returns The changed creature, or `undefined` when there was nothing the
 *   operator may change.
 * @throws {WasmError} When core cannot be reached, or refuses the request.
 */
export function coreMutateCreature(
  request: CoreMutationRequest,
  random: RandomSource,
  mutateFn: ((request: string, random: RandomSource) => string) | null =
    getMutateCreatureFn(),
  loadError: Error | null = getWasmLoadError(),
): CoreMutation | undefined {
  const answer = callRewrite(
    "mutate_creature",
    "a neuron or synapse",
    mutateFn && ((json) => mutateFn(json, random)),
    loadError,
    () => request,
    (response, ctx) => {
      if (response.changed === false) return { ok: true as const };
      const creature = asRecord(response.creature);
      if (!creature) {
        throw new WasmError(
          `mutate_creature sent no creature: ${describe(ctx.answer)}`,
          "INVALID_REQUEST",
        );
      }
      return {
        ok: true as const,
        mutation: {
          creature: creature as unknown as CreatureExport,
          site: response.site as string | undefined,
        },
      };
    },
  );
  if (!answer.ok) {
    throw new WasmError(
      `mutate_creature refused ${request.operator}: ${answer.message}`,
      "INVALID_REQUEST",
    );
  }
  return answer.mutation;
}
