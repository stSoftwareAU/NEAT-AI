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
 * Already-resolved IDs are preserved: in-process callers hand in live runtime
 * handles and match the result back against them. Import boundaries ask for
 * {@link isAdmissibleStructuralNeuronId}, so a supplied structural ID outside
 * that range is re-derived from its UUID, with numeric references remapped
 * alongside it.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  deterministicIdFromUuid,
  ensureIdAbove,
  isAdmissibleStructuralNeuronId,
  outputNeuronId,
} from "@architecture/NeuronId.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import type { MemeticWireData } from "@blackbox/MemeticWireData.ts";
import { DEFAULT_ANCESTRY_DEPTH } from "@blackbox/MemeticInterface.ts";

/** Options for {@link normaliseCreatureExport}. */
export interface NormaliseCreatureExportOptions {
  /**
   * The IDs were supplied from outside this process, so hidden/constant IDs
   * must pass {@link isAdmissibleStructuralNeuronId}. Leave unset for exports
   * of live creatures: their handles may legally sit outside that range.
   */
  suppliedIds?: boolean;
}

function isResolvedIds(
  json: CreatureExport,
  keepsHandle: (id: unknown) => boolean,
): boolean {
  for (let i = 0; i < json.synapses.length; i++) {
    const s = json.synapses[i];
    if (s.fromId === undefined || s.toId === undefined) return false;
  }
  let outputIndex = 0;
  for (let i = 0; i < json.neurons.length; i++) {
    const n = json.neurons[i];
    if (n.type === "output") {
      if (n.id !== outputNeuronId(outputIndex++)) return false;
    } else if (!keepsHandle(n.id)) return false;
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
 * @returns Changed numeric handles keyed by their original spelling, if any.
 * @param json - A CreatureExport that uses UUID fields for neuron/synapse identity
 * @param options - Set `suppliedIds` when `json` comes from outside the process
 */
export function normaliseCreatureExport(
  json: CreatureExport,
  options: NormaliseCreatureExportOptions = {},
): ReadonlyMap<string, number> | undefined {
  const keepsHandle: (id: unknown) => boolean = options.suppliedIds
    ? isAdmissibleStructuralNeuronId
    : Number.isSafeInteger;

  // Round-trip from exportJSON (no memetic): ids already attached in builder — skip.
  if (!json.memetic && isResolvedIds(json, keepsHandle)) {
    return;
  }

  // Build UUID → integer ID mapping
  const uuidToId = new Map<string, number>();
  const ambiguousUUIDs = new Set<string>();
  const registerUUID = (uuid: string, id: number): void => {
    if (uuidToId.has(uuid)) ambiguousUUIDs.add(uuid);
    uuidToId.set(uuid, id);
  };
  // Track incorrect numeric IDs that need remapping (e.g. output neurons
  // assigned positive IDs by CRISPR append)
  const idRemap = new Map<string, number>();

  // Pre-populate input neuron mappings
  for (let i = 0; i < json.input; i++) {
    registerUUID(`input-${i}`, i);
  }

  // Assign integer IDs to neurons
  let outputIndex = 0;
  for (const neuron of json.neurons) {
    if (neuron.type === "output") {
      const correctId = outputNeuronId(outputIndex);
      if (neuron.id !== undefined && neuron.id !== correctId) {
        // Output neuron has wrong ID (e.g. from CRISPR append) — remap
        idRemap.set(String(neuron.id), correctId);
      }
      (neuron as { id: number }).id = correctId;
      if (neuron.uuid) {
        registerUUID(neuron.uuid, correctId);
      }
      outputIndex++;
    } else {
      // Hidden or constant neuron
      if (!keepsHandle(neuron.id)) {
        if (neuron.id !== undefined && !neuron.uuid) {
          throw new TopologyError(
            "Structural neuron requires a UUID when its supplied ID is unsuitable",
            "INVALID_STATE",
          );
        }
        if (neuron.uuid) {
          const id = deterministicIdFromUuid(neuron.uuid);
          if (neuron.id !== undefined) idRemap.set(String(neuron.id), id);
          (neuron as { id: number }).id = id;
          ensureIdAbove(id);
        }
      }
      if (neuron.uuid) {
        registerUUID(neuron.uuid, neuron.id!);
      }
    }
  }

  // Resolved handles distinguish neurons when repair-time UUID labels are
  // ambiguous. Otherwise UUIDs take precedence, including when an unsuitable
  // structural ID overlaps a canonical input/output handle.
  for (const synapse of json.synapses) {
    if (
      synapse.fromUUID && uuidToId.has(synapse.fromUUID) &&
      (synapse.fromId === undefined || !ambiguousUUIDs.has(synapse.fromUUID))
    ) {
      const id = uuidToId.get(synapse.fromUUID);
      if (id !== undefined) {
        (synapse as { fromId: number }).fromId = id;
      }
    } else if (
      synapse.fromId !== undefined && idRemap.has(String(synapse.fromId))
    ) {
      (synapse as { fromId: number }).fromId = idRemap.get(
        String(synapse.fromId),
      )!;
    }
    if (
      synapse.toUUID && uuidToId.has(synapse.toUUID) &&
      (synapse.toId === undefined || !ambiguousUUIDs.has(synapse.toUUID))
    ) {
      const id = uuidToId.get(synapse.toUUID);
      if (id !== undefined) {
        (synapse as { toId: number }).toId = id;
      }
    } else if (
      synapse.toId !== undefined && idRemap.has(String(synapse.toId))
    ) {
      (synapse as { toId: number }).toId = idRemap.get(String(synapse.toId))!;
    }
  }

  // Normalise memetic data: convert string UUID keys to integer IDs
  if (json.memetic) {
    normaliseMemeticData(
      json.memetic as unknown as MemeticWireData,
      uuidToId,
      idRemap,
      DEFAULT_ANCESTRY_DEPTH,
    );
  }
  return idRemap.size ? idRemap : undefined;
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
  idRemap: Map<string, number>,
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
      const converted = convertMapKeys(weightMap, uuidToId, idRemap);
      // Also convert toUUID → toId in weight entries
      for (const numKey of Object.keys(converted)) {
        const entries = converted[Number(numKey)];
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            if (entry?.toId !== undefined && idRemap.has(String(entry.toId))) {
              entry.toId = idRemap.get(String(entry.toId))!;
            }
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
      idRemap,
    );
  }
  // Normalise ancestry snapshots
  if (remainingDepth > 0 && Array.isArray(memetic.ancestry)) {
    for (const snapshot of memetic.ancestry) {
      normaliseMemeticData(snapshot, uuidToId, idRemap, remainingDepth - 1);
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
  idRemap: Map<string, number>,
): Record<number, unknown> {
  const result: Record<number, unknown> = {};
  for (const key of Object.keys(obj)) {
    const numKey = Number(key);
    if (idRemap.has(key)) {
      result[idRemap.get(key)!] = obj[key];
    } else if (Number.isFinite(numKey)) {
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
