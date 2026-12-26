/**
 * NeuronSerialization.ts - JSON import/export for neurons.
 *
 * Extracted from Neuron.ts (Issue #1599) to keep the Neuron class
 * under 500 lines and each module focused on a single responsibility.
 */

import { addTags } from "@stsoftware/tags/mod";
import type { Creature } from "@creature";
import { Neuron } from "@architecture/Neuron.ts";
import {
  carriesLiveNeuronHandle,
  deterministicIdFromUuid,
  ensureIdAbove,
  isAdmissibleStructuralNeuronId,
  isOutputNeuronId,
  nextNeuronId,
  outputIndexFromId,
} from "@architecture/NeuronId.ts";
import type {
  NeuronExport,
  NeuronInternal,
} from "@architecture/NeuronInterfaces.ts";
import { TopologyError } from "@errors/TopologyError.ts";

/**
 * UUID string used in exports and synapse endpoints.
 * - Output neurons: canonical "output-N" (N = output index)
 * - Hidden/constant: stable `neuron.uuid` (set at creation or loaded from JSON)
 *
 * Use `type === "output"` for the output-N mapping, not `id < 0` alone: any
 * non-output neuron must not be mislabelled from a stray negative runtime id.
 */
export function neuronUuid(neuron: Neuron): string {
  if (neuron.type === "output" && isOutputNeuronId(neuron.id)) {
    return `output-${outputIndexFromId(neuron.id)}`;
  }
  if (neuron.uuid) {
    return neuron.uuid;
  }
  throw new TopologyError(
    "Hidden or constant neuron is missing a stable uuid",
    "MISSING_NEURON_UUID",
  );
}

/**
 * Wire-style label for validation logs and operator-facing errors (GRQ / Issue #1958).
 * Matches export endpoints (`input-N`, `output-N`, hidden `uuid`) — not runtime integer ids.
 */
export function neuronWireLabelForDiagnostics(
  neuron: Neuron,
  arrayIndex: number,
): string {
  if (neuron.type === "input") {
    return `input-${arrayIndex}`;
  }
  if (neuron.type === "output" && isOutputNeuronId(neuron.id)) {
    return `output-${outputIndexFromId(neuron.id)}`;
  }
  if (neuron.uuid) {
    return neuron.uuid;
  }
  if (isOutputNeuronId(neuron.id)) {
    return `non-output-negative-id-${neuron.id}@index-${arrayIndex}`;
  }
  return `missing-uuid@index-${arrayIndex}`;
}

/**
 * Converts the neuron to a JSON export object.
 * Wire format uses stable `uuid` only; integer `id` is internal (Issue #1958).
 */
export function exportJSON(neuron: Neuron): NeuronExport {
  if (neuron.type === "input") {
    throw new TopologyError(
      `Should not be exporting 'input'`,
      "INVALID_NEURON_TYPE",
    );
  }

  const uuid = neuronUuid(neuron);

  if (neuron.type === "constant") {
    return {
      type: neuron.type,
      uuid: uuid,
      bias: neuron.bias,
      frozen: neuron.frozen ? true : undefined,
      tags: neuron.tags ? [...neuron.tags] : undefined,
    };
  } else {
    return {
      type: neuron.type,
      uuid: uuid,
      bias: neuron.bias,
      squash: neuron.squash,
      frozen: neuron.frozen ? true : undefined,
      tags: neuron.tags ? [...neuron.tags] : undefined,
    };
  }
}

/**
 * Converts the neuron to an internal JSON format with index.
 * Issue #1958: Uses integer neuron IDs instead of UUID strings.
 */
export function internalJSON(
  neuron: Neuron,
  indx: number,
): NeuronInternal {
  if (neuron.type === "input") {
    return {
      type: neuron.type,
      index: indx,
      tags: neuron.tags ? [...neuron.tags] : undefined,
    };
  } else if (neuron.type === "constant") {
    return {
      type: neuron.type,
      index: indx,
      id: neuron.id,
      bias: neuron.bias,
      tags: neuron.tags ? [...neuron.tags] : undefined,
    };
  } else {
    return {
      type: neuron.type,
      index: indx,
      id: neuron.id,
      bias: neuron.bias,
      squash: neuron.squash,
      tags: neuron.tags ? [...neuron.tags] : undefined,
    };
  }
}

/**
 * Convert a JSON object to a Neuron instance.
 * Assigns a runtime integer ID from `json.id`, or derives one deterministically
 * from `json.uuid` when a structural ID is absent or unsuitable. A live
 * creature's handle is always kept. Unsafe ID-only legacy snapshots are refused
 * before they can affect allocation.
 */
export function fromJSON(
  json: NeuronExport | NeuronInternal,
  creature: Creature,
): Neuron {
  let id: number;
  const structural = json.type === "hidden" || json.type === "constant";
  const keepsSuppliedId = json.id !== undefined &&
    (!structural || isAdmissibleStructuralNeuronId(json.id) ||
      carriesLiveNeuronHandle(json));
  if (structural && json.id !== undefined && !keepsSuppliedId && !json.uuid) {
    throw new TopologyError(
      "Structural neuron requires a UUID when its supplied ID is unsuitable",
      "INVALID_STATE",
    );
  }
  if (keepsSuppliedId) {
    id = json.id!;
    ensureIdAbove(id);
  } else if (json.uuid) {
    id = deterministicIdFromUuid(json.uuid);
    ensureIdAbove(id);
  } else {
    id = nextNeuronId();
  }

  let uuid: string | undefined;
  if (typeof json.uuid === "string") {
    uuid = json.uuid;
  } else if (
    json.id !== undefined &&
    (json.type === "hidden" || json.type === "constant")
  ) {
    // Legacy snapshots that only stored integer ids: tie a stable label to that id
    // so the same file always re-imports with the same uuid string.
    uuid = `legacy-neuron-${json.id}`;
  }

  const neuron = new Neuron(
    id,
    json.type,
    json.bias ? json.bias : 0,
    creature,
    json.squash,
    uuid,
  );

  if (json.frozen) {
    neuron.frozen = true;
  }

  if (json.tags) {
    addTags(neuron, json);
  }
  return neuron;
}
