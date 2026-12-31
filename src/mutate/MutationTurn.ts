/**
 * @module
 *
 * A creature's turn to mutate, which NEAT-AI-core carries out (Issue #4453).
 *
 * Copying a large creature costs far more than changing it, so the whole turn,
 * its repair included, is one call. This hands core the live creature and the
 * random numbers, and puts the answer back on the same neurons. Core also says
 * what the changed creature remembers of what it was (Issue #4490).
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { MemeticInterface } from "@blackbox/MemeticInterface.ts";
import type { MemeticWireData } from "@blackbox/MemeticWireData.ts";
import type { Creature } from "@creature";
import { convertMemeticToIntIds } from "@creature/CreatureSerialization.ts";
import { convertMemeticExportToWireJson } from "@creature/MemeticWireExport.ts";
import {
  applyCoreGraph,
  exportCoreGraph,
  toCoreWire,
} from "@compact/CoreGraphAdapter.ts";
import { getRandomNumberGenerator } from "@utils/RandomNumberGenerator.ts";
import {
  coreMutateCreature,
  type CoreMutation,
  type CoreMutationName,
  type CoreMutationOptions,
} from "@wasm/WasmMutateCreature.ts";

/** One mutation to make. */
export interface PlannedMutation {
  operator: CoreMutationName;
  /**
   * Indices of the neurons to stay near, less any the creature does not have.
   * None is the whole creature.
   */
  focus?: number[];
}

export interface MutationTurn {
  /** Whether the creature is no longer as it was. */
  changed: boolean;
  /** What became of each mutation, in order. */
  mutations: (CoreMutation & {
    /** Index of the neuron changed, or `-1` when it is gone or none was. */
    siteIndex: number;
  })[];
  /** The creature as core was given it. */
  before: CreatureExport;
}

/** A creature as Rust reads it for a change. */
export interface MutationWire {
  wire: CreatureExport;
  /** The name `wire` gives each neuron, by its runtime id. */
  uuids: ReadonlyMap<number, string>;
  /**
   * Puts what Rust made of `wire` on the creature, on the same neurons.
   *
   * @param newIds Runtime ids for neurons that are not in `wire`, by UUID. The
   *   others that are new are given one.
   */
  putBack(changed: CreatureExport, newIds?: Record<string, number>): void;
}

/** @param remember Whether Rust is to have the memetic record as well. */
export function toMutationWire(
  creature: Creature,
  remember: boolean,
): MutationWire {
  const source = exportCoreGraph(creature);
  delete source.memetic;
  const { wire, uuids, ids, fromWire } = toCoreWire(source);
  if (remember && creature.memetic) {
    wire.memetic = convertMemeticExportToWireJson(
      creature,
      creature.memetic,
      uuids,
    );
  }
  return {
    wire,
    uuids,
    putBack(changed, newIds = {}) {
      for (const [uuid, id] of Object.entries(newIds)) ids.set(uuid, id);
      applyCoreGraph(creature, fromWire(changed), { mayAdd: true });
      const memetic = changed.memetic as MemeticWireData | undefined;
      creature.memetic = memetic &&
        convertMemeticToIntIds(memetic, ids).memetic as MemeticInterface;
    },
  };
}

/**
 * Make `planned` in turn, and then the repair, if one is asked for.
 *
 * With nothing planned the repair is made anyway. The creature is as it was when
 * this throws.
 *
 * @param remember Whether a changed creature keeps a memetic record. Without
 *   one of its own, it is given one from what it was, if that had a score.
 */
export function takeMutationTurn(
  creature: Creature,
  planned: PlannedMutation[],
  options?: CoreMutationOptions,
  repair?: { forwardOnly: boolean },
  remember = false,
): MutationTurn {
  const { wire, uuids, putBack } = toMutationWire(creature, remember);
  const turn = coreMutateCreature({
    creature: wire,
    mutations: planned.map(({ operator, focus }) => ({
      operator,
      focus: focus?.flatMap((index) => creature.neurons[index] ?? [])
        .map((neuron) => uuids.get(neuron.id)!),
    })),
    options,
    repair,
    remember: remember ? { score: creature.score } : undefined,
  }, () => getRandomNumberGenerator().random());

  const places = new Map(
    turn.creature?.neurons.map((n, i) => [n.uuid, creature.input + i]),
  );
  if (turn.creature) putBack(turn.creature);
  return {
    changed: turn.creature !== undefined,
    mutations: turn.mutations.map((mutation) => ({
      ...mutation,
      siteIndex: places.get(mutation.site) ?? -1,
    })),
    before: wire,
  };
}
