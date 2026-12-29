/**
 * Converts creatures to the format that NEAT-AI-Discovery reads.
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { normaliseCreatureExport } from "@architecture/NormaliseCreatureExport.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import type { RustCreature } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryTypes.ts";

/**
 * Converts a creature export to the Rust format expected by the discovery module.
 *
 * Public `exportJSON()` carries stable wire UUIDs only. Rust discovery accepts
 * UUID-based wire identities only.
 */
export function creatureToRustFormat(
  creature: CreatureExport,
): RustCreature {
  const json = structuredClone(creature) as CreatureExport;
  normaliseCreatureExport(json);

  const requireWireUuid = (
    value: string | undefined,
    label: string,
  ): string => {
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
    throw new TopologyError(
      `Rust discovery input requires stable wire uuid for ${label}`,
      "MISSING_NEURON_UUID",
    );
  };

  return {
    neurons: json.neurons.map((n) => ({
      uuid: requireWireUuid(
        n.uuid,
        `${n.type} neuron${n.id !== undefined ? ` ${n.id}` : ""}`,
      ),
      type: n.type,
      squash: n.squash || "IDENTITY",
      bias: n.bias || 0,
    })),
    synapses: json.synapses.map((s) => ({
      from_uuid: requireWireUuid(
        s.fromUUID,
        `synapse source${s.fromId !== undefined ? ` ${s.fromId}` : ""}`,
      ),
      to_uuid: requireWireUuid(
        s.toUUID,
        `synapse destination${s.toId !== undefined ? ` ${s.toId}` : ""}`,
      ),
      weight: s.weight,
    })),
    input: json.input,
    output: json.output,
  };
}
