/**
 * @module
 *
 * Contract for activations that operate over a whole `Neuron` rather than a
 * single scalar: forward activation with tracing. Aggregate-style activations
 * implement this instead of the scalar `ActivationInterface` because they need
 * the neuron's incoming connections and state.
 */

import type { Neuron } from "@architecture/Neuron.ts";
import type { AbstractActivationInterface } from "@methods/activations/AbstractActivationInterface.ts";

export interface NeuronActivationInterface extends AbstractActivationInterface {
  activateAndTrace(neuron: Neuron): number;
  activate(neuron: Neuron): number;
}
