/**
 * NormaliseCreatureExport.ts - Backward-compatible normalisation for legacy
 * CreatureExport objects.
 *
 * Issue #1958: The integer neuron ID migration replaced UUID strings with
 * integer IDs. CreatureExport supports both formats for backward
 * compatibility. This utility ensures `id`, `fromId`, and `toId` fields
 * are populated so that all downstream functions can use integer IDs
 * consistently.
 *
 * When a CreatureExport already has integer IDs, this is a no-op.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { ensureIdAbove, outputNeuronId } from "@architecture/NeuronId.ts";
import type { MemeticWireData } from "@blackbox/MemeticWireData.ts";
import { DEFAULT_ANCESTRY_DEPTH } from "@blackbox/MemeticInterface.ts";

/**
 * Deterministic integer ID from a UUID string.
 * Duplicated from NeuronSerialization.ts to avoid circular imports.
 * Must produce the same values as the original.
 */
function deterministicIdFromUuid(uuid: string): number {
  let hash = 0;
  for (let i = 0; i < uuid.length; i++) {
    const chr = uuid.charCodeAt(i);
    hash = ((hash << 5) - hash + chr) | 0;
  }
  return 1_000_000 + Math.abs(hash % 1_999_000_000);
}

function isResolvedIds(json: CreatureExport): boolean {
  for (let i = 0; i < json.synapses.length; i++) {
    const s = json.synapses[i];
    if (s.fromId === undefined || s.toId === undefined) return false;
  }
  for (let i = 0; i < json.neurons.length; i++) {
    const n = json.neurons[i];
    if ((n as { id?: number }).id === undefined) return false;
  }
  return true;
}

/**
 * Ensures every neuron has an `id` field and every synapse has
 * `fromId` / `toId` fields.
 *
 * Mutates the input object in place. Safe to call multiple times
 * (idempotent).
 *
 * @param json - A CreatureExport that uses UUID fields for neuron/synapse identity
 */
export function normaliseCreatureExport(json: CreatureExport): void {
  // Round-trip from exportJSON (no memetic): ids already attached in builder — skip.
  if (!json.memetic && isResolvedIds(json)) {
    return;
  }

  // Build UUID → integer ID mapping
  const uuidToId = new Map<string, number>();
  // Track incorrect numeric IDs that need remapping (e.g. output neurons
  // assigned positive IDs by CRISPR append)
  const idRemap = new Map<number, number>();

  // Pre-populate input neuron mappings
  for (let i = 0; i < json.input; i++) {
    uuidToId.set(`input-${i}`, i);
  }

  // Assign integer IDs to neurons
  let outputIndex = 0;
  for (const neuron of json.neurons) {
    if (neuron.type === "output") {
      const correctId = outputNeuronId(outputIndex);
      if (neuron.id !== undefined && neuron.id !== correctId) {
        // Output neuron has wrong ID (e.g. from CRISPR append) — remap
        idRemap.set(neuron.id, correctId);
      }
      (neuron as { id: number }).id = correctId;
      if (neuron.uuid) {
        uuidToId.set(neuron.uuid, correctId);
      }
      outputIndex++;
    } else {
      // Hidden or constant neuron
      if (neuron.id === undefined) {
        if (neuron.uuid) {
          const id = deterministicIdFromUuid(neuron.uuid);
          (neuron as { id: number }).id = id;
          ensureIdAbove(id);
        }
      }
      if (neuron.uuid) {
        uuidToId.set(neuron.uuid, neuron.id!);
      }
    }
  }

  // Assign fromId / toId to synapses
  for (const synapse of json.synapses) {
    if (synapse.fromId === undefined && synapse.fromUUID) {
      const id = uuidToId.get(synapse.fromUUID);
      if (id !== undefined) {
        (synapse as { fromId: number }).fromId = id;
      }
    } else if (synapse.fromId !== undefined && idRemap.has(synapse.fromId)) {
      (synapse as { fromId: number }).fromId = idRemap.get(synapse.fromId)!;
    }
    if (synapse.toId === undefined && synapse.toUUID) {
      const id = uuidToId.get(synapse.toUUID);
      if (id !== undefined) {
        (synapse as { toId: number }).toId = id;
      }
    } else if (synapse.toId !== undefined && idRemap.has(synapse.toId)) {
      (synapse as { toId: number }).toId = idRemap.get(synapse.toId)!;
    }
  }

  // Normalise memetic data: convert string UUID keys to integer IDs
  if (json.memetic) {
    normaliseMemeticData(
      json.memetic as unknown as MemeticWireData,
      uuidToId,
      DEFAULT_ANCESTRY_DEPTH,
    );
  }
}

/**
 * Normalise memetic data by converting string UUID keys to integer IDs.
 * Handles weights, biases, and ancestry snapshots.
 *
 * Issue #3816: reading is deliberately more permissive than writing. The
 * canonical wire shape (`test/fixtures/golden/README.md`) is the row array;
 * the map branch below is **backward compatibility only**, for creature JSON
 * already saved to disk, and is never produced by
 * `convertMemeticExportToWireJson`. Accepting a shape here does not make it a
 * supported output.
 *
 * Issue #4412: the walk stops {@link DEFAULT_ANCESTRY_DEPTH} levels below the
 * root, because `importCheckpoint` runs it on untrusted JSON. Deeper snapshots
 * are left as they arrived; the load path (`truncateAncestryDepth` in
 * `@creature/CreatureSerialization.ts`) drops them.
 *
 * @param remainingDepth - Nested ancestry levels still permitted below `memetic`
 */
function normaliseMemeticData(
  memetic: MemeticWireData,
  uuidToId: Map<string, number>,
  remainingDepth: number,
): void {
  if (memetic.weights) {
    if (Array.isArray(memetic.weights)) {
      // The canonical shape: an array of {fromUUID, toUUID, weight} rows.
      const acc: Record<number, { toId: number; weight: number }[]> = {};
      for (const row of memetic.weights) {
        if (!row || typeof row !== "object") continue;
        if (
          typeof row.fromUUID !== "string" || typeof row.toUUID !== "string"
        ) {
          continue;
        }
        const fromId = uuidToId.get(row.fromUUID);
        const toId = uuidToId.get(row.toUUID);
        if (fromId === undefined || toId === undefined) continue;
        if (!acc[fromId]) acc[fromId] = [];
        acc[fromId].push({ toId, weight: row.weight });
      }
      (memetic as unknown as Record<string, unknown>).weights = acc;
    } else {
      // Backward compatibility only (Issue #3816): the legacy map shape, kept
      // readable indefinitely for creatures already on disk. Not an output.
      const weightMap = memetic.weights as Record<string, unknown>;
      const converted = convertMapKeys(weightMap, uuidToId);
      // Also convert toUUID → toId in weight entries
      for (const numKey of Object.keys(converted)) {
        const entries = converted[Number(numKey)];
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            if (
              typeof entry === "object" && entry !== null &&
              entry.toUUID !== undefined && entry.toId === undefined
            ) {
              const id = uuidToId.get(entry.toUUID);
              if (id !== undefined) entry.toId = id;
            }
          }
        }
      }
      (memetic as unknown as Record<string, unknown>).weights = converted;
    }
  }
  if (memetic.biases) {
    (memetic as unknown as Record<string, unknown>).biases = convertMapKeys(
      memetic.biases as Record<string, unknown>,
      uuidToId,
    );
  }
  // Normalise ancestry snapshots
  if (remainingDepth > 0 && Array.isArray(memetic.ancestry)) {
    for (const snapshot of memetic.ancestry) {
      normaliseMemeticData(snapshot, uuidToId, remainingDepth - 1);
    }
  }
}

/**
 * Convert string UUID keys in an object to integer ID keys.
 * Returns a new object with converted keys.
 */
function convertMapKeys(
  obj: Record<string, unknown>,
  uuidToId: Map<string, number>,
): Record<number, unknown> {
  const result: Record<number, unknown> = {};
  for (const key of Object.keys(obj)) {
    const numKey = Number(key);
    if (Number.isFinite(numKey)) {
      // Already a numeric key
      result[numKey] = obj[key];
    } else {
      // String UUID key - convert to integer
      const id = uuidToId.get(key);
      if (id !== undefined) {
        result[id] = obj[key];
      }
    }
  }
  return result;
}

/**
 * Convenience wrapper: normalises and returns the same object.
 * Useful for inline usage: `const json = normalised({ ... })`.
 */
export function normalised(json: CreatureExport): CreatureExport {
  normaliseCreatureExport(json);
  return json;
}
