/**
 * What discovery changes in a creature, and the one change that evolution makes
 * itself.
 *
 * Rust makes the changes, in `neat-ai/src/discovery/construction/`.
 *
 * @module DiscoveryCandidates
 */

import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CandidateSynapse } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { getLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

export type DiscoveryChangeType =
  | "add-synapses"
  | "add-neurons"
  | "coordinated-structural"
  | "remove-synapse"
  | "remove-neuron"
  | "remove-low-impact"
  | "cache-informed-removal"
  | "change-squash"
  | "combo-add-remove"
  | "combo-add-change"
  | "combo-all"
  | "combo-best-of-category"
  | "combo-successful";

/** Details of a discovered neuron for logging/debugging. */
export interface DiscoveredNeuronDetails {
  /** Short ID of the newly added hidden neuron (from creature after adding). */
  addedNeuronShortID?: string;
  /** Stable wire-format source endpoint. */
  fromNeuronUuid: string;
  /** Stable wire-format target endpoint. */
  toNeuronUuid: string;
  /** Incoming weight (source -> new neuron). */
  incomingWeight: number;
  /** Outgoing weight (new neuron -> target). */
  outgoingWeight: number;
  /** Bias of the new neuron. */
  bias: number;
  /** Activation function (squash) of the new neuron. */
  squash: string;
}

interface Answer {
  /** The new creature's file, if there is one. */
  creature: string | null;
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
}

/**
 * `baseCreature` with all of `synapses` that it can take, or undefined when it
 * can take none.
 */
export function addDiscoveredSynapses(
  baseCreature: Creature,
  discoveryID: string,
  synapses: CandidateSynapse[],
  failureCacheDir?: string,
): Creature | undefined {
  const { creature: file, lines } = callNeatAi<Answer>(
    "discovery.addSynapses",
    {
      creature: exportJSON(baseCreature),
      seed: seedForElsewhere(),
      discoveryID,
      synapses,
      failureCacheDir: failureCacheDir || undefined,
    },
  );
  for (const { level, text } of lines) getLogger()[level](text);
  if (!file) return undefined;
  const creature = Creature.fromJSON(JSON.parse(file));
  CreatureUtil.makeUUID(creature);
  return creature;
}
