/**
 * Creatures with one of discovery's changes, for tests that say what a change
 * leaves behind.
 *
 * @module
 */

import type { Creature } from "@creature";
import type { CoordinatedStructuralCandidate } from "@architecture/ErrorGuidedStructuralEvolution/CoordinatedStructuralCandidate.ts";
import type {
  DiscoverResult,
  RemovalCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type {
  CandidateHarmfulNeuron,
  CandidateNeuron,
  CandidateSquash,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import type { DiscoveryChangeType } from "@discovery/DiscoveryCandidates.ts";
import { buildCandidates } from "../fixtures/discovery/Candidates.ts";

/** What discovery found when it found nothing. */
const NOTHING: DiscoverResult = {
  ID: "test",
  addHelpfulSynapses: undefined,
  addHelpfulNeurons: undefined,
  removeHarmfulSynapse: undefined,
  removeHarmfulNeurons: undefined,
  removalCandidates: undefined,
  candidateSquashes: undefined,
};

/** `creature` with a change of `type`, or undefined when it cannot be made. */
function change(
  creature: Creature,
  type: DiscoveryChangeType,
  found: Partial<DiscoverResult>,
  failureCacheDir?: string,
): Creature | undefined {
  const candidates = buildCandidates(
    creature,
    { ...NOTHING, ...found },
    { singlesOnly: true, failureCacheDir },
  );
  return candidates.find(({ change }) => change.type === type)?.creature;
}

export function addNeurons(
  creature: Creature,
  addHelpfulNeurons: CandidateNeuron[],
  failureCacheDir?: string,
): Creature | undefined {
  const found = { addHelpfulNeurons };
  return change(creature, "add-neurons", found, failureCacheDir);
}

export function changeSquash(
  creature: Creature,
  candidateSquashes: CandidateSquash[],
): Creature | undefined {
  const found = { candidateSquashes };
  return change(creature, "change-squash", found);
}

export function removeHarmfulNeuron(
  creature: Creature,
  harmful: CandidateHarmfulNeuron,
): Creature | undefined {
  const found = { removeHarmfulNeurons: [harmful] };
  return change(creature, "remove-neuron", found);
}

export function removeLowImpactNeuron(
  creature: Creature,
  removal: RemovalCandidate,
): Creature | undefined {
  const found = { removalCandidates: [removal] };
  return change(creature, "remove-low-impact", found);
}

/** Follows a plan. The creature stays as it is when nothing can be done. */
export function coordinate(
  creature: Creature,
  plan: CoordinatedStructuralCandidate,
): Creature {
  const found = { coordinatedStructuralCandidates: [plan] };
  return change(creature, "coordinated-structural", found) ?? creature;
}
