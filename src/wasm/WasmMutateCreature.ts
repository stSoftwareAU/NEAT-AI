/**
 * The bridge to NEAT-AI-core's `mutate_creature_turn`: one creature's turn to mutate,
 * with the random numbers from here (Issue #4453).
 *
 * It owns the wire shape and nothing else. Core chooses each place to change,
 * makes the change, tidies up after it and repairs the result. There is no
 * TypeScript fallback, so a missing bundle, or an answer that is not one, throws
 * a {@link WasmError}.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { WasmError } from "@errors/WasmError.ts";
import type { NeuronRole } from "@neat/SquashEffectivenessTracker.ts";
import {
  getMutateCreatureFn,
  getWasmLoadError,
} from "@wasm/WasmModuleLoader.ts";
import { asRecord, callRewrite, describe } from "@wasm/WasmPruneShared.ts";

/** The operators, by their `Mutation` names. */
export type CoreMutationName =
  | "ADD_NODE"
  | "SUB_NODE"
  | "ADD_CONN"
  | "SUB_CONN"
  | "MOD_WEIGHT"
  | "MOD_BIAS"
  | "MOD_SQUASH"
  | "ADD_SELF_CONN"
  | "SUB_SELF_CONN"
  | "ADD_BACK_CONN"
  | "SUB_BACK_CONN"
  | "ADD_SKIP_CONN"
  | "SWAP_NODES";

/** What holds a weight or a bias down as it changes. `null` is no limit. */
export interface CoreRegularisation {
  enabled: boolean;
  maxAbsolute: number | null;
  maxChange: number | null;
  l2Strength: number;
  preferSmallChanges: boolean;
  smallChangeScale: number;
}

/** What earlier changes of squash did, by the role of the neuron. */
export interface CoreSquashEffect {
  minSamples: number;
  explorationWeight: number;
  boltzmannBeta: number;
  fanInLowThreshold: number;
  fanInHighThreshold: number;
  roles: {
    role: NeuronRole;
    sampleCount: number;
    ema: Record<string, number>;
  }[];
}

/** What tunes the operators. An absent one is core's default. */
export interface CoreMutationOptions {
  structuralWeightScale?: number;
  structuralNewbornGraceRounds?: number;
  skipMinRunLength?: number;
  weightRegularisation?: CoreRegularisation;
  biasRegularisation?: CoreRegularisation;
  squashWeights?: [name: string, weight: number][];
  keepOutputSquash?: boolean;
  deepChainSquashBias?: number;
  deepChainMinLength?: number;
  squashEffect?: CoreSquashEffect;
}

export interface CoreMutationRequest {
  creature: CreatureExport;
  /** Made in turn. `focus` holds wire UUIDs; absent is the whole creature. */
  mutations: { operator: CoreMutationName; focus?: string[] }[];
  options?: CoreMutationOptions;
  /** The repair to finish with, unless no mutation was made. Absent is none. */
  repair?: { forwardOnly: boolean };
  /**
   * Keep a memetic record: the creature's own, or one started from it if it has
   * a score. Absent is no record.
   */
  remember?: { score?: number };
}

/** What became of one of the request's mutations. */
export interface CoreMutation {
  changed: boolean;
  /** Wire UUID of the neuron changed. Absent when it is gone. */
  site?: string;
  /** The change of squash to record, when the options held a `squashEffect`. */
  resquash?: { role: NeuronRole; squash: string };
}

export interface CoreMutationTurn {
  mutations: CoreMutation[];
  /** Absent when nothing changed. */
  creature?: CreatureExport;
}

/** Answers a number in `[0, 1)`. */
export type RandomSource = () => number;

/**
 * Give a creature its turn to mutate.
 *
 * @throws {WasmError} When core cannot be reached, or refuses the request.
 */
export function coreMutateCreature(
  request: CoreMutationRequest,
  random: RandomSource,
  mutateFn: ((request: string, random: RandomSource) => string) | null =
    getMutateCreatureFn(),
  loadError: Error | null = getWasmLoadError(),
): CoreMutationTurn {
  const answer = callRewrite(
    "mutate_creature_turn",
    "a neuron or synapse",
    mutateFn && ((json) => mutateFn(json, random)),
    loadError,
    () => request,
    (response, ctx) => {
      const { mutations, creature } = response;
      if (
        !Array.isArray(mutations) ||
        mutations.length !== request.mutations.length ||
        (creature === undefined
          ? mutations.some((mutation) => mutation.changed !== false)
          : !asRecord(creature))
      ) {
        throw new WasmError(
          `mutate_creature_turn sent no turn: ${describe(ctx.answer)}`,
          "INVALID_REQUEST",
        );
      }
      return { ok: true as const, turn: { mutations, creature } };
    },
  );
  if (!answer.ok) {
    const operators = request.mutations.map((one) => one.operator).join(", ");
    throw new WasmError(
      `mutate_creature_turn refused ${
        operators || "a repair"
      }: ${answer.message}`,
      "INVALID_REQUEST",
    );
  }
  return answer.turn as CoreMutationTurn;
}
