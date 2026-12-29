/**
 * What the Rust discovery caches are told about a candidate.
 *
 * @module DiscoveryCacheRequest
 */

import type { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { getDiscoveryVersion } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import { buildDiscoveryWireRequest } from "@discovery/DiscoveryWireFormat.ts";
import { subnetworkIndexSize } from "@discovery/SubnetworkHashIndex.ts";

/** The fields that name a candidate. */
export function candidateFields({ change, creature }: DiscoveryCandidate) {
  return { change, creature: exportJSON(creature) };
}

/** The fields that record how a candidate did. */
export function attemptFields(
  cacheDir: string,
  candidate: DiscoveryCandidate,
  metadata: object,
  baseCreature?: Creature,
) {
  return {
    cacheDir,
    ...candidateFields(candidate),
    base: baseCreature && exportJSON(baseCreature),
    metadata,
    discoveryVersion: getDiscoveryVersion(),
    rustRequest: baseCreature &&
      buildDiscoveryWireRequest(baseCreature, candidate),
    indexSize: subnetworkIndexSize(),
  };
}
