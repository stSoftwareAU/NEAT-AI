/**
 * The bridge to what NEAT-AI-core remembers of a creature's past changes:
 * `restore_memetic` and `memetic_history` (Issue #4490).
 *
 * It owns the wire shape and nothing else. There is no TypeScript fallback, so a
 * missing bundle, or an answer in another shape, throws a {@link WasmError}.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { MemeticWireData } from "@blackbox/MemeticWireData.ts";
import type { MemeticWeightWireRow } from "@creature/MemeticWireExport.ts";
import { WasmError } from "@errors/WasmError.ts";
import {
  getMemeticFns,
  getWasmLoadError,
  type MemeticFns,
} from "@wasm/WasmModuleLoader.ts";
import {
  asRecord,
  callRewrite,
  describe,
  requiredRecords,
} from "@wasm/WasmPruneShared.ts";

/** Which way a value has been heading, and how hard to follow it. */
export interface CoreMomentum {
  /** From 0.5, for a value that keeps turning, to 2, for one that does not. */
  factor: number;
  /** 1 when the value has been rising, -1 when falling, and 0 for neither. */
  suggestedDirection: number;
}

export interface CoreMemeticHistory {
  /** By wire UUID. A value recorded fewer than twice has none. */
  biases: Record<string, CoreMomentum>;
  weights: (Omit<MemeticWeightWireRow, "weight"> & CoreMomentum)[];
  /** What the next generation's record holds as its ancestry. */
  ancestry: MemeticWireData[];
}

function ask<T>(
  name: keyof MemeticFns,
  request: unknown,
  read: (response: Record<string, unknown>, answer: string) => T | undefined,
  core: MemeticFns | null,
  loadError: Error | null,
): T {
  const answered = callRewrite(
    name,
    "a memory",
    core && core[name],
    loadError,
    () => request,
    (response, { answer }) => {
      const value = read(response, answer);
      if (value !== undefined) return { ok: true as const, value };
      throw new WasmError(
        `${name} sent another shape: ${describe(answer)}`,
        "INVALID_REQUEST",
      );
    },
  );
  if (answered.ok) return answered.value;
  throw new WasmError(
    `${name} refused: ${answered.message}`,
    "INVALID_REQUEST",
  );
}

/**
 * Put a creature back to what `record` describes.
 *
 * @returns The creature, or none when the record names what the creature does
 *   not have, or one of several synapses between the same two neurons.
 * @throws {WasmError} When core cannot be reached, or refuses the creature.
 */
export function coreRestoreMemetic(
  request: { creature: CreatureExport; score?: number; record: unknown },
  core: MemeticFns | null = getMemeticFns(),
  loadError: Error | null = getWasmLoadError(),
): CreatureExport | undefined {
  return ask(
    "restore_memetic",
    request,
    ({ creature }) => {
      if (creature !== undefined && !asRecord(creature)) return undefined;
      return { creature: creature as CreatureExport | undefined };
    },
    core,
    loadError,
  ).creature;
}

/**
 * Where the biases and weights of a record have been heading.
 *
 * @throws {WasmError} When core cannot be reached, or cannot read the record.
 */
export function coreMemeticHistory(
  record: unknown,
  core: MemeticFns | null = getMemeticFns(),
  loadError: Error | null = getWasmLoadError(),
): CoreMemeticHistory {
  return ask(
    "memetic_history",
    record,
    (response, answer) => {
      const biases = asRecord(response.biases);
      if (!biases) return undefined;
      const ctx = { exportName: "memetic_history", answer };
      return {
        biases,
        weights: requiredRecords(response.weights, "weights", ctx),
        ancestry: requiredRecords(response.ancestry, "ancestry", ctx),
      } as unknown as CoreMemeticHistory;
    },
    core,
    loadError,
  );
}
