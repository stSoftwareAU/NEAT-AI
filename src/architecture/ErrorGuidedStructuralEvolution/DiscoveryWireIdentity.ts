/**
 * @module
 *
 * Translates neuron identity across the Discovery boundary: stable wire UUIDs
 * (`input-2`, `output-0`, or a hidden neuron's UUID) on one side, ephemeral
 * runtime integer ids on the other.
 *
 * Every payload that leaves the process — Discovery requests, caches, replay
 * inputs, the Rust FFI — must carry UUIDs only (Issue #1958), while the
 * in-memory topology is addressed by runtime id. This module is the single
 * place that maps between the two, so callers resolve identity here rather than
 * threading ad-hoc lookups through the pipeline.
 *
 * Unresolvable references are returned to the caller rather than dropped, so a
 * bad identifier fails loudly instead of silently degrading a candidate.
 */
import type { Creature } from "@creature";
import { neuronUuid } from "@neuron/NeuronSerialization.ts";

export function buildWireToRuntimeIdMap(
  creature: Creature,
): Map<string, number> {
  const wireToId = new Map<string, number>();
  for (let i = 0; i < creature.input; i++) {
    wireToId.set(`input-${i}`, i);
  }
  for (const neuron of creature.neurons) {
    if (neuron.type === "input") continue;
    wireToId.set(neuronUuid(neuron), neuron.id);
  }
  return wireToId;
}

export function buildRuntimeIdToWireMap(
  creature: Creature,
): Map<number, string> {
  const idToWire = new Map<number, string>();
  for (let i = 0; i < creature.input; i++) {
    idToWire.set(i, `input-${i}`);
  }
  for (const neuron of creature.neurons) {
    if (neuron.type === "input") continue;
    idToWire.set(neuron.id, neuronUuid(neuron));
  }
  return idToWire;
}

/**
 * The UUIDs of the neurons in `refs`, each of which is
 *   - a UUID, such as `input-2460`,
 *   - the id that a neuron has in this process, or
 *   - that id as text.
 *
 * What is none of these stays as it is. The search then says that it does not
 * know it.
 */
export function focusNeuronUuids(
  creature: Creature,
  refs: readonly (number | string)[],
): string[] {
  const idToWire = buildRuntimeIdToWireMap(creature);
  const wires = new Set(idToWire.values());
  const tokens = refs.map((ref) => String(ref).trim()).filter(Boolean);
  return tokens.map((token) =>
    wires.has(token) ? token : idToWire.get(Number(token)) ?? token
  );
}
