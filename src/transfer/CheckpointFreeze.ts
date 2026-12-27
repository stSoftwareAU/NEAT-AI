/** Checkpoint freeze target conversion at the persistence boundary. */
import type { CheckpointInterface } from "./CheckpointInterface.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import {
  parseSynapseTripleKey,
  synapseTripleKey,
} from "@architecture/SynapseKey.ts";

export interface FreezeTargets {
  neurons: string[];
  synapses: string[];
}

function invalidTarget(): never {
  throw new TopologyError(
    "[Checkpoint] malformed or unrecoverable freeze target; re-export from the original live creature with valid freeze selections.",
    "INVALID_STATE",
  );
}

/** Resolve endpoints once, retaining the distinction between pairs and triples. */
export function convertFreezeTargets(
  neurons: unknown,
  synapses: unknown,
  resolve: (target: string | number) => string | undefined,
): FreezeTargets {
  function endpoint(target: unknown): string {
    if (typeof target !== "string" && typeof target !== "number") {
      invalidTarget();
    }
    const uuid = resolve(target);
    if (!uuid) invalidTarget();
    return uuid;
  }
  if (neurons !== undefined && !Array.isArray(neurons)) invalidTarget();
  if (synapses !== undefined && !Array.isArray(synapses)) invalidTarget();
  return {
    neurons: Array.from(neurons ?? []).map(endpoint),
    synapses: Array.from(synapses ?? []).map((key: unknown) => {
      if (typeof key !== "string") invalidTarget();
      const { from, to, type } = parseSynapseTripleKey(key);
      if (
        !from || !to ||
        !["", "condition", "positive", "negative"].includes(type)
      ) invalidTarget();
      const fromUuid = endpoint(from);
      const toUuid = endpoint(to);
      return key.includes(":")
        ? synapseTripleKey(fromUuid, toUuid, type)
        : `${fromUuid}->${toUuid}`;
    }),
  };
}

/** Read legacy aliases before any normalisation, without guessing UUID hashes. */
export function checkpointFreezeTargets(
  checkpoint: CheckpointInterface,
): FreezeTargets {
  if (checkpoint.version === "2.0.0") {
    if (checkpoint.frozenNeuronIds !== undefined) invalidTarget();
    return convertFreezeTargets(
      checkpoint.frozenNeuronUuids,
      checkpoint.frozenSynapseKeys,
      (target) => typeof target === "string" ? target : undefined,
    );
  }
  if (
    checkpoint.version !== "1.0.0" || checkpoint.frozenNeuronUuids !== undefined
  ) invalidTarget();
  const aliases = new Map<string, Set<string>>();
  const uuidCounts = new Map<string, number>();
  function add(id: number, uuid: string): void {
    const key = String(id);
    const values = aliases.get(key) ?? new Set<string>();
    values.add(uuid);
    aliases.set(key, values);
  }
  for (let i = 0; i < checkpoint.creature.input; i++) {
    const uuid = `input-${i}`;
    add(i, uuid);
    uuidCounts.set(uuid, 1);
  }
  for (const n of checkpoint.creature.neurons) {
    if (!n.uuid) continue;
    uuidCounts.set(n.uuid, (uuidCounts.get(n.uuid) ?? 0) + 1);
    const id = n.id ??
      (n.type === "output" && n.uuid.startsWith("output-")
        ? -(Number(n.uuid.slice(7)) + 1)
        : undefined);
    if (id !== undefined) add(id, n.uuid);
  }
  return convertFreezeTargets(
    checkpoint.frozenNeuronIds,
    checkpoint.frozenSynapseKeys,
    (target) => {
      if (typeof target === "string" && uuidCounts.has(target)) {
        return uuidCounts.get(target) === 1 ? target : undefined;
      }
      const values = aliases.get(String(target));
      if (values?.size !== 1) return undefined;
      const uuid = [...values][0];
      return uuidCounts.get(uuid) === 1 ? uuid : undefined;
    },
  );
}
