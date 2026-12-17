/**
 * Type guards for activation interface duck-typing.
 *
 * These replace unsafe `as unknown` casts when checking whether an activation
 * implements optional capabilities like `simplifyBias()`.
 *
 * @module
 */

import type { AbstractActivationInterface } from "@methods/activations/AbstractActivationInterface.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
import type { NeuronActivationInterface } from "@methods/activations/NeuronActivationInterface.ts";
import type { SimplifyBiasInterface } from "@optimize/SimplifyBiasInterface.ts";

/**
 * Check whether an activation is a scalar squash, whose maths is called through
 * the WASM bridge (`@wasm/ActivationMethods.ts`) by name.
 *
 * Aggregate activations (`MAXIMUM`, `MINIMUM`, `IF`) operate over a whole
 * neuron via `activate(neuron)`, so they are the activations that implement
 * `NeuronActivationInterface.activate` and are excluded by this guard. Callers
 * use it to avoid asking the bridge for a scalar squash of an aggregate
 * (Issue #3419).
 */
export function hasScalarSquash(
  activation: AbstractActivationInterface,
): activation is ActivationInterface {
  return typeof (activation as unknown as NeuronActivationInterface)
    .activate !== "function";
}

/** Check whether an activation implements the `simplifyBias()` method. */
export function hasSimplifyBias(
  activation: AbstractActivationInterface,
): activation is AbstractActivationInterface & SimplifyBiasInterface {
  return typeof (activation as unknown as SimplifyBiasInterface)
    .simplifyBias === "function";
}
