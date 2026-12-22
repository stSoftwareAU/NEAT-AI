/**
 * Explicit refit of one frozen bias or one frozen weight.
 *
 * Issue #4260: freezing keeps a neuron's bias and a synapse's weight out of
 * mutation, and structural edits leave frozen parts in place. A caller who
 * deliberately wants to move a frozen value does so here: each caller-supplied
 * finite value (at most `MAX_SAFE_WEIGHT_BIAS` in magnitude) becomes its own
 * candidate creature, with only that one bias or weight replaced and the frozen
 * flag kept. Several values are never put into one creature, and no scoring
 * happens here — the caller scores each candidate, so rejecting one value never
 * drops another. A value beyond the shared weight/bias magnitude limit is
 * rejected per value rather than silently clamped on load.
 *
 * Issue #4338: which target a request names, whether it is frozen and whether
 * the value is usable are NEAT-AI-core's `refit_frozen`, the one copy the
 * family shares. This module keeps NEAT-AI's own magnitude limit and carries
 * back what core does not model (tags, memetic record) by copying core's new
 * value onto NEAT-AI's own export.
 *
 * @module FrozenRefit
 */

import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { SynapseRole } from "@architecture/SynapseKey.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { WasmError } from "@errors/WasmError.ts";
import { MAX_SAFE_WEIGHT_BIAS } from "@utils/WeightBiasClamp.ts";
import { coreRefitFrozen } from "@wasm/WasmFrozenStructure.ts";

/** The single frozen value to refit, named by export UUIDs. */
export type FrozenRefitTarget =
  | { kind: "bias"; neuron: string }
  | { kind: "weight"; from: string; to: string; type?: SynapseRole };

/** One entry per supplied value, in order. */
export type FrozenRefitCandidate =
  | { value: number; accepted: true; creature: Creature }
  | { value: number; accepted: false; reason: string };

function describe(target: FrozenRefitTarget): string {
  return target.kind === "bias"
    ? `bias of neuron "${target.neuron}"`
    : `weight of synapse "${target.from}" -> "${target.to}"${
      target.type ? ` (${target.type})` : ""
    }`;
}

/** Where core put the refitted value, read back by identity. */
function refittedValue(
  refitted: CreatureExport,
  target: FrozenRefitTarget,
): number | undefined {
  if (target.kind === "bias") {
    return refitted.neurons.find((n) => n.uuid === target.neuron)?.bias;
  }
  return refitted.synapses.find((s) =>
    s.fromUUID === target.from && s.toUUID === target.to &&
    (target.type === undefined || (s.type ?? undefined) === target.type)
  )?.weight;
}

/** Where NEAT-AI's own export keeps the same value. */
function apply(
  exp: CreatureExport,
  target: FrozenRefitTarget,
  value: number,
): void {
  if (target.kind === "bias") {
    exp.neurons.find((n) => n.uuid === target.neuron)!.bias = value;
    return;
  }
  exp.synapses.find((s) =>
    s.fromUUID === target.from && s.toUUID === target.to &&
    (target.type === undefined || (s.type ?? undefined) === target.type)
  )!.weight = value;
}

/**
 * Produces one candidate creature per value, each with only the targeted frozen
 * bias or weight replaced.
 *
 * @throws ValidationError when `values` is not an array, or core refuses the
 * target (it does not exist, is not frozen, or for a weight is ambiguous).
 */
export function refitFrozenCandidates(
  creature: Creature,
  target: FrozenRefitTarget,
  values: readonly number[],
): FrozenRefitCandidate[] {
  const label = describe(target);
  if (!Array.isArray(values)) {
    throw new ValidationError(
      `Cannot refit ${label}: values must be an array of numbers`,
      "OTHER",
    );
  }

  const base: CreatureExport = creature.exportJSON();
  // Core judges the target before the value, so a probe with 0 settles the
  // target once, even when `values` is empty.
  const probe = coreRefitFrozen(base, target, 0);
  if (!probe.ok) {
    const detail = probe.reason === "AMBIGUOUS"
      ? `ambiguous, ${probe.message}; name the type`
      : probe.message;
    throw new ValidationError(`Cannot refit ${label}: ${detail}`, "OTHER");
  }

  return values.map((value): FrozenRefitCandidate => {
    // JSON has no NaN or Infinity, so a non-finite value cannot reach core.
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { value, accepted: false, reason: "value is not a finite number" };
    }
    // Loading clamps a bias or weight to this magnitude, so a larger value
    // would come back as a different experiment from the one reported.
    if (Math.abs(value) > MAX_SAFE_WEIGHT_BIAS) {
      return {
        value,
        accepted: false,
        reason:
          `value magnitude exceeds the limit of ${MAX_SAFE_WEIGHT_BIAS} for a weight or bias`,
      };
    }
    const result = coreRefitFrozen(base, target, value);
    if (!result.ok) {
      return { value, accepted: false, reason: result.message };
    }
    const refitted = refittedValue(result.creature, target);
    if (refitted === undefined) {
      throw new WasmError(
        `Core refit_frozen answered without the ${label}`,
        "INVALID_REQUEST",
      );
    }
    const exp = structuredClone(base);
    apply(exp, target, refitted);
    return { value, accepted: true, creature: Creature.fromJSON(exp) };
  });
}
