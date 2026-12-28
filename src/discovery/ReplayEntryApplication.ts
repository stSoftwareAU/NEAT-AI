/**
 * Replay Entry Application Module
 *
 * Handles applying success cache entries to creatures during replay,
 * including detecting already-applied changes and applying structural
 * modifications via the Rust discovery request data.
 *
 * Extracted from DiscoveryReplayRunner.ts as part of #1598.
 */

import type {
  CandidateNeuron,
  CandidateSynapse,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import {
  applyCoordinatedStructuralCandidate,
} from "@architecture/ErrorGuidedStructuralEvolution/ApplyCoordinatedStructuralCandidate.ts";
import {
  buildWireToRuntimeIdMap,
  resolveCandidateNeuronEndpoints,
  resolveCandidateSynapseEndpoints,
  resolveCoordinatedEdgeEndpoints,
  resolveWireToRuntimeId,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import type { Creature } from "@creature";
import type { DiscoveryWireRequest } from "@discovery/DiscoveryWireFormat.ts";
import { weightExponent } from "@utils/NeatAiLibrary.ts";
import type { SuccessCacheEntry } from "@discovery/SuccessCache.ts";
import {
  parseSynapseTripleKey,
  synapseTripleKey,
} from "@architecture/SynapseKey.ts";

function getRustRequest(entry: SuccessCacheEntry): DiscoveryWireRequest {
  return entry.rustRequest ?? {};
}

function safeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function isNeuronPresent(creature: Creature, id: number): boolean {
  return creature.neurons.some((n) => n.id === id);
}

function isSynapsePresent(
  creature: Creature,
  fromId: number,
  toId: number,
  type?: string,
): boolean {
  const exported = exportJSONWithRuntimeIds(creature);
  return exported.synapses.some((s) =>
    s.fromId === fromId && s.toId === toId && (s.type ?? "") === (type ?? "")
  );
}

function resolveSynapseDetailsEndpoints(
  wireToId: Map<string, number>,
  details:
    | {
      fromNeuronUuid?: string;
      toNeuronUuid?: string;
    }
    | undefined,
): { fromId: number; toId: number } | undefined {
  if (!details) return undefined;
  if (!details.fromNeuronUuid || !details.toNeuronUuid) {
    return undefined;
  }
  const fromId = resolveWireToRuntimeId(
    wireToId,
    details.fromNeuronUuid,
  );
  const toId = resolveWireToRuntimeId(
    wireToId,
    details.toNeuronUuid,
  );
  if (fromId === undefined || toId === undefined) {
    return undefined;
  }
  return { fromId, toId };
}

function nearlyEqual(a: number, b: number): boolean {
  if (a === b) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const diff = Math.abs(a - b);
  if (diff <= 1e-12) return true;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return diff <= 1e-7 * scale;
}

/**
 * Determines whether a success cache entry has already been applied to the creature.
 *
 * Checks structural presence of the change (neuron/synapse existence, squash values)
 * to avoid redundant application during replay.
 *
 * `precomputedWireToId` is the base creature's wire-UUID → runtime-id map. It is
 * topology-invariant across cache entries, so callers that check many entries
 * against the same creature (e.g. `supplementFromCache`) pass it in once instead
 * of rebuilding it per entry (Issue #3475). Omit it for standalone one-off checks.
 */
export function isAlreadyApplied(
  creature: Creature,
  entry: SuccessCacheEntry,
  precomputedWireToId?: Map<string, number>,
): boolean {
  const type = entry.changeType;
  const req = getRustRequest(entry);
  const wireToId = precomputedWireToId ?? buildWireToRuntimeIdMap(creature);

  // Fast-path: structural removals.
  if (type === "remove-low-impact") {
    const c = req.removalCandidate;
    if (!c?.neuronUuid) return false;
    const neuronId = resolveWireToRuntimeId(
      wireToId,
      c.neuronUuid,
    );
    return neuronId !== undefined
      ? !isNeuronPresent(creature, neuronId)
      : false;
  }
  if (type === "remove-neuron") {
    const c = req.harmfulNeuronCandidate;
    if (!c?.neuronUuid) return false;
    const neuronId = resolveWireToRuntimeId(
      wireToId,
      c.neuronUuid,
    );
    return neuronId !== undefined
      ? !isNeuronPresent(creature, neuronId)
      : false;
  }
  if (type === "remove-synapse") {
    const c = req.harmfulSynapseCandidate;
    const candidateEndpoints = c
      ? resolveCandidateSynapseEndpoints(wireToId, c)
      : undefined;
    if (candidateEndpoints) {
      return !isSynapsePresent(
        creature,
        candidateEndpoints.fromId,
        candidateEndpoints.toId,
      );
    }
    const details = req.synapseDetails;
    const detailEndpoints = resolveSynapseDetailsEndpoints(wireToId, details);
    if (detailEndpoints) {
      return !isSynapsePresent(
        creature,
        detailEndpoints.fromId,
        detailEndpoints.toId,
      );
    }
    return false;
  }

  if (type === "add-synapses") {
    const c = req.synapseCandidate;
    if (!c) return false;
    const endpoints = resolveCandidateSynapseEndpoints(
      wireToId,
      c,
    );
    if (!endpoints) return false;
    return isSynapsePresent(creature, endpoints.fromId, endpoints.toId);
  }

  if (type === "change-squash") {
    const c = req.squashCandidate;
    if (!c?.neuronUuid) {
      return false;
    }
    const neuronId = resolveWireToRuntimeId(
      wireToId,
      c.neuronUuid,
    );
    if (neuronId === undefined || !c?.squash) {
      return false;
    }
    const neuron = creature.neurons.find((n) => n.id === neuronId);
    return neuron?.squash === c.squash;
  }

  // Coordinated structural candidates are multi-op groups and may not be
  // trivially "already applied" (eg remove/remove/add sequences).
  // We treat them as already applied only when we can verify every operation.
  if (type === "coordinated-structural") {
    const spec = req.coordinatedStructuralCandidate;
    const ops = spec?.operations;
    if (!Array.isArray(ops) || ops.length === 0) return false;

    // Reduce the ordered operation list into a final expected state per edge.
    // This handles weight adjustments that Rust expresses as remove+add on the
    // same synapse: the last op wins.
    const expectedByEdge = new Map<
      string,
      { present: boolean; weight?: number }
    >();
    const edgeKey = (fromId: number, toId: number, type?: string): string =>
      synapseTripleKey(fromId, toId, type);

    for (const op of ops) {
      if (!op || typeof op.type !== "string") return false;
      if (op.type === "removeSynapse") {
        const endpoints = resolveCoordinatedEdgeEndpoints(wireToId, op);
        if (!endpoints) return false;
        expectedByEdge.set(edgeKey(endpoints.fromId, endpoints.toId), {
          present: false,
        });
        continue;
      }
      if (op.type === "addSynapse") {
        const endpoints = resolveCoordinatedEdgeEndpoints(wireToId, op);
        if (!endpoints) return false;
        expectedByEdge.set(edgeKey(endpoints.fromId, endpoints.toId), {
          present: true,
          weight: op.weight,
        });
        continue;
      }
      if (op.type === "setWeight") {
        const endpoints = resolveCoordinatedEdgeEndpoints(wireToId, op);
        if (!endpoints) return false;
        const key = edgeKey(endpoints.fromId, endpoints.toId);
        const existing = expectedByEdge.get(key);
        // setWeight is a no-op if the synapse doesn't exist. If the edge is
        // already marked as absent (from a prior removeSynapse), leave it absent.
        if (existing?.present === false) {
          // No-op: leave the edge as absent.
          continue;
        }
        // Otherwise, update the weight (synapse must be present).
        expectedByEdge.set(key, {
          present: true,
          weight: op.weight,
        });
        continue;
      }
      // Unknown op: do not assume applied.
      return false;
    }

    const exported = exportJSONWithRuntimeIds(creature);
    for (const [key, expected] of expectedByEdge.entries()) {
      const parsed = parseSynapseTripleKey(key);
      const fromId = Number(parsed.from);
      const toId = Number(parsed.to);
      const synapse = exported.synapses.find((s) =>
        s.fromId === fromId &&
        s.toId === toId &&
        (s.type ?? "") === parsed.type
      );

      if (!expected.present) {
        if (synapse) return false;
        continue;
      }

      if (!synapse) return false;
      if (expected.weight === undefined) return false;
      if (!nearlyEqual(synapse.weight, expected.weight)) return false;
    }

    return true;
  }

  if (type === "add-neurons") {
    // Approximate match using the same exponent-bucketing approach as the cache key.
    const details = req.neuronDetails;
    const endpoints = details
      ? resolveCandidateNeuronEndpoints(
        wireToId,
        details as unknown as CandidateNeuron,
      )
      : undefined;
    const fromId = endpoints?.fromId;
    const toId = endpoints?.toId;
    if (fromId === undefined || toId === undefined) return false;

    const inW = safeNumber(details?.incomingWeight);
    const outW = safeNumber(details?.outgoingWeight);
    const bias = safeNumber(details?.bias);
    const squash = typeof details?.squash === "string"
      ? details.squash
      : undefined;
    if (
      inW === undefined || outW === undefined || bias === undefined || !squash
    ) {
      return false;
    }

    const inExp = weightExponent(inW);
    const outExp = weightExponent(outW);
    const biasExp = weightExponent(bias);

    // Find a hidden neuron with matching squash + bias magnitude that links from->hidden->to
    const exported = exportJSONWithRuntimeIds(creature);
    for (const neuron of creature.neurons) {
      if (neuron.type !== "hidden") continue;
      if (neuron.squash !== squash) continue;
      if (weightExponent(neuron.bias) !== biasExp) continue;

      const inSyn = exported.synapses.find((s) =>
        s.fromId === fromId && s.toId === neuron.id
      );
      const outSyn = exported.synapses.find((s) =>
        s.fromId === neuron.id && s.toId === toId
      );
      if (!inSyn || !outSyn) continue;
      if (weightExponent(inSyn.weight) !== inExp) continue;
      if (weightExponent(outSyn.weight) !== outExp) continue;
      return true;
    }
    return false;
  }

  // Unknown type: do not assume applied.
  return false;
}

/**
 * Applies a success cache entry to a creature using the stored Rust request data.
 *
 * Each entry type maps to a specific `DiscoverStructure` method that performs
 * the structural modification.
 */
export function applyEntryUsingRustRequest(
  baseCreature: Creature,
  entry: SuccessCacheEntry,
): Creature | undefined {
  const req = getRustRequest(entry);
  const discoveryID = entry.key || "replay";

  switch (entry.changeType) {
    case "coordinated-structural": {
      const coordinated = req.coordinatedStructuralCandidate;
      if (!coordinated) return undefined;
      return applyCoordinatedStructuralCandidate(baseCreature, coordinated);
    }
    case "add-synapses": {
      const synapse = req.synapseCandidate;
      if (!synapse) return undefined;
      return DiscoverStructure.addHelpfulSynapses(
        discoveryID,
        baseCreature,
        [synapse],
      );
    }
    case "add-neurons": {
      const neuron = req.neuronCandidate;
      if (!neuron) return undefined;
      return DiscoverStructure.addHelpfulNeurons(
        discoveryID,
        baseCreature,
        [neuron],
      );
    }
    case "change-squash": {
      const squash = req.squashCandidate;
      if (!squash) return undefined;
      return DiscoverStructure.changeSquash(
        discoveryID,
        baseCreature,
        [squash],
      );
    }
    case "remove-synapse": {
      const synapse = req.harmfulSynapseCandidate ?? req.synapseCandidate;
      const details = req.synapseDetails;
      const resolved = synapse ??
        (details &&
            details.fromNeuronUuid &&
            details.toNeuronUuid
          ? {
            fromNeuronUuid: details.fromNeuronUuid,
            toNeuronUuid: details.toNeuronUuid,
            weight: 0,
            targetNeuronImpact: 0,
            expectedCreatureErrorReduction: 0,
            expectedCreatureScoreGain: 0,
            improvedCount: 0,
            totalCount: 0,
          } satisfies CandidateSynapse
          : undefined);
      if (!resolved) return undefined;
      const removed = DiscoverStructure.removeSynapse(
        discoveryID,
        baseCreature,
        resolved,
      );
      return removed ?? undefined;
    }
    case "remove-neuron": {
      const neuron = req.harmfulNeuronCandidate;
      if (!neuron) return undefined;
      const removed = DiscoverStructure.removeHarmfulNeuron(
        discoveryID,
        baseCreature,
        neuron,
      );
      return removed ?? undefined;
    }
    case "remove-low-impact": {
      const c = req.removalCandidate;
      if (!c) return undefined;
      const removed = DiscoverStructure.removeLowImpactNeuron(
        discoveryID,
        baseCreature,
        c,
      );
      return removed ?? undefined;
    }
    default:
      return undefined;
  }
}
