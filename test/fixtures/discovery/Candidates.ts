import type { CoordinatedStructuralCandidate } from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import type {
  DiscoverResult,
  RemovalCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import type {
  DiscoveredNeuronDetails,
  DiscoveryChangeType,
} from "@discovery/DiscoveryCandidates.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** Details of a synapse removal for caching/logging. */
interface SynapseRemovalDetails {
  /** Stable wire-format source endpoint. */
  fromNeuronUuid: string;
  /** Stable wire-format target endpoint. */
  toNeuronUuid: string;
}

/** What was changed to make a creature. */
export interface DiscoveryCandidateChange {
  type: DiscoveryChangeType;
  description?: string;
  expectedErrorReduction?: number;
  sampleSize?: number;
  /** Details of discovered neurons (for single neuron candidates). */
  neuronDetails?: DiscoveredNeuronDetails;
  /** Original Rust coordinated structural candidate response (for coordinated-structural candidates). */
  coordinatedStructuralCandidate?: CoordinatedStructuralCandidate;
  /** Details of synapse removal (for synapse removal candidates). */
  synapseDetails?: SynapseRemovalDetails;
  /** Original Rust synapse candidate response (for add-synapses candidates). */
  synapseCandidate?: CandidateSynapse;
  /** Original Rust neuron candidate response (for add-neurons candidates). */
  neuronCandidate?: CandidateNeuron;
  /** Original Rust squash candidate response (for change-squash candidates). */
  squashCandidate?: CandidateSquash;
  /** Original Rust removal candidate response (for remove-low-impact candidates). */
  removalCandidate?: RemovalCandidate;
  /** Original harmful neuron candidate response (for remove-neuron candidates). */
  harmfulNeuronCandidate?: CandidateHarmfulNeuron;
  /** Original harmful synapse candidate response (for remove-synapse candidates). */
  harmfulSynapseCandidate?: CandidateSynapse;
}

/** A creature that discovery would try, and what was changed to make it. */
export interface DiscoveryCandidate {
  creature: Creature;
  change: DiscoveryCandidateChange;
}

/** The creatures that a discovery cycle makes of what the search `found`. */
export function buildCandidates(
  creature: Creature,
  found: DiscoverResult,
  options: { singlesOnly?: boolean; failureCacheDir?: string } = {},
): DiscoveryCandidate[] {
  const { candidates } = callNeatAi<{
    candidates: { creature: string; change: DiscoveryCandidateChange }[];
  }>("discovery.buildCandidates", {
    creature: exportJSON(creature),
    seed: seedForElsewhere(),
    discovery: found,
    ...options,
  });
  return candidates.map(({ creature: file, change }) => {
    const changed = Creature.fromJSON(JSON.parse(file));
    CreatureUtil.makeUUID(changed);
    return { creature: changed, change };
  });
}
