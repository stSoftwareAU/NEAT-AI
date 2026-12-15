/**
 * Explicit refit of one frozen bias or one frozen weight.
 *
 * Issue #4260: freezing keeps a neuron's bias and a synapse's weight out of
 * mutation, and structural edits leave frozen parts in place. A caller who
 * deliberately wants to move a frozen value does so here: each caller-supplied
 * finite value (at most `MAX_SAFE_WEIGHT_BIAS` in magnitude) becomes its own candidate creature, with only that one bias or
 * weight replaced and the frozen flag kept. Several values are never put into
 * one creature, and no scoring happens here — the caller scores each candidate,
 * so rejecting one value never drops another. A value beyond the shared
 * weight/bias magnitude limit is rejected per value rather than silently
 * clamped on load.
 *
 * @module FrozenRefit
 */

import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { SynapseRole } from "@architecture/SynapseKey.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { MAX_SAFE_WEIGHT_BIAS } from "@utils/WeightBiasClamp.ts";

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

/**
 * Produces one candidate creature per value, each with only the targeted frozen
 * bias or weight replaced.
 *
 * @throws ValidationError when `values` is not an array, or the target does not
 * exist, is not frozen, or (for a weight) is ambiguous.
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
  let apply: (exp: CreatureExport, value: number) => void;

  if (target.kind === "bias") {
    const idx = base.neurons.findIndex((n) => n.uuid === target.neuron);
    if (idx < 0) {
      throw new ValidationError(
        `Cannot refit ${label}: no such neuron`,
        "OTHER",
      );
    }
    if (!base.neurons[idx].frozen) {
      throw new ValidationError(
        `Cannot refit ${label}: the neuron is not frozen`,
        "OTHER",
      );
    }
    apply = (exp, value) => {
      exp.neurons[idx].bias = value;
    };
  } else {
    const matches: number[] = [];
    base.synapses.forEach((s, i) => {
      if (
        s.fromUUID === target.from && s.toUUID === target.to &&
        (target.type === undefined || (s.type ?? undefined) === target.type)
      ) matches.push(i);
    });
    if (matches.length === 0) {
      throw new ValidationError(
        `Cannot refit ${label}: no such synapse`,
        "OTHER",
      );
    }
    if (matches.length > 1) {
      throw new ValidationError(
        `Cannot refit ${label}: ambiguous, the pair carries ${matches.length} roles; name the type`,
        "OTHER",
      );
    }
    const idx = matches[0];
    if (!base.synapses[idx].frozen) {
      throw new ValidationError(
        `Cannot refit ${label}: the synapse is not frozen`,
        "OTHER",
      );
    }
    apply = (exp, value) => {
      exp.synapses[idx].weight = value;
    };
  }

  return values.map((value): FrozenRefitCandidate => {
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
    const exp = structuredClone(base);
    apply(exp, value);
    return { value, accepted: true, creature: Creature.fromJSON(exp) };
  });
}
