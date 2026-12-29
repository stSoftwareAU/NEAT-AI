/**
 * @module
 *
 * What the file of a discovery success says about the proposal behind it.
 *
 * The Rust library writes and reads these files, see
 * `neat-ai/src/discovery/cycle/wire.rs`. Neurons go by their UUIDs in them.
 */
import { TopologyError } from "@errors/TopologyError.ts";
import { appendAll } from "@utils/ArrayAppend.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import type { RemovalCandidate } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type {
  CoordinatedStructuralCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import type {
  DiscoveredNeuronDetails,
  SynapseRemovalDetails,
} from "@discovery/DiscoveryCandidates.ts";

export const DISCOVERY_WIRE_SCHEMA_VERSION = 2;

export interface WireCandidateSynapse extends CandidateSynapse {}

export interface WireCandidateNeuron extends CandidateNeuron {}

export interface WireCandidateSquash extends CandidateSquash {}

export interface WireRemovalCandidate extends RemovalCandidate {}

export interface WireCandidateHarmfulNeuron extends CandidateHarmfulNeuron {}

export interface WireDiscoveredNeuronDetails extends DiscoveredNeuronDetails {}

export interface WireSynapseRemovalDetails extends SynapseRemovalDetails {}

type WireCoordinatedOperation =
  | {
    type: "removeSynapse";
    fromNeuronUuid: string;
    toNeuronUuid: string;
  }
  | {
    type: "addSynapse";
    fromNeuronUuid: string;
    toNeuronUuid: string;
    weight: number;
  }
  | {
    type: "setWeight";
    fromNeuronUuid: string;
    toNeuronUuid: string;
    weight: number;
  }
  | {
    type: "addNeuron";
    neuronUuid: string;
    neuronType: "hidden" | "output";
    squash: string;
    bias: number;
    insertBeforeNeuronUuid?: string;
  }
  | {
    type: "removeNeuron";
    neuronUuid: string;
  }
  | {
    type: "changeSquash";
    neuronUuid: string;
    squash: string;
  }
  | {
    type: "setBias";
    neuronUuid: string;
    bias: number;
  };

export interface WireCoordinatedStructuralCandidate
  extends Omit<CoordinatedStructuralCandidate, "operations"> {
  operations: WireCoordinatedOperation[];
}

export interface DiscoveryWireRequest {
  neuronDetails?: WireDiscoveredNeuronDetails;
  neuronCandidate?: WireCandidateNeuron;
  coordinatedStructuralCandidate?: WireCoordinatedStructuralCandidate;
  synapseCandidate?: WireCandidateSynapse;
  squashCandidate?: WireCandidateSquash;
  removalCandidate?: WireRemovalCandidate;
  harmfulNeuronCandidate?: WireCandidateHarmfulNeuron;
  harmfulSynapseCandidate?: WireCandidateSynapse;
  synapseDetails?: WireSynapseRemovalDetails;
}

const LEGACY_DISCOVERY_ID_KEYS = new Set([
  "fromNeuronId",
  "toNeuronId",
  "neuronId",
  "fromId",
  "toId",
  "insertBeforeNeuronId",
  "removedNeuronIds",
]);

export function assertNoLegacyDiscoveryIdFields(value: unknown): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      // Issue #2900: stack-safe append; `current` can be a wide creature array
      // (synapses/neurons), so spreading risks RangeError on large payloads.
      appendAll(stack, current);
      continue;
    }
    for (const [key, nested] of Object.entries(current)) {
      if (LEGACY_DISCOVERY_ID_KEYS.has(key)) {
        throw new TopologyError(
          `Discovery wire payload leaked runtime id field '${key}'`,
          "INVALID_STATE",
        );
      }
      stack.push(nested);
    }
  }
}
