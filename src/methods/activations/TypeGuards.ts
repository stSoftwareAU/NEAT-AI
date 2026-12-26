/**
 * Type guards for activation interface duck-typing.
 *
 * These replace unsafe `as unknown` casts when checking whether an activation
 * implements optional capabilities like `fix()`.
 *
 * @module
 */

import type { AbstractActivationInterface } from "@methods/activations/AbstractActivationInterface.ts";
import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
import type { NeuronFixableInterface } from "@methods/activations/NeuronFixableInterface.ts";

/** Check whether an activation implements the `fix(neuron)` method. */
export function isFixableActivation(
  activation: AbstractActivationInterface,
): activation is NeuronFixableInterface {
  return typeof (activation as NeuronFixableInterface).fix === "function";
}

/**
 * Check whether an activation is a scalar squash, whose maths is called through
 * the WASM bridge (`@wasm/ActivationMethods.ts`) by name.
 *
 * Aggregate activations (`MAXIMUM`, `MINIMUM`, `IF`) read a neuron's inward
 * synapses one by one, so they are the activations with wiring to repair and
 * the ones that implement `fix(neuron)`. Callers use this guard to avoid asking
 * the bridge for a scalar squash of an aggregate (Issue #3419).
 */
export function hasScalarSquash(
  activation: AbstractActivationInterface,
): activation is ActivationInterface {
  return !isFixableActivation(activation);
}
