import type { DiscoverRecord } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { Neuron } from "@architecture/Neuron.ts";
import type { NeuronActivationInterface } from "@methods/activations/NeuronActivationInterface.ts";
import { ActivationRange } from "@propagate/ActivationRange.ts";
import { limitValue } from "@propagate/BackPropagation.ts";

/**
 * @deprecated No longer used. Replace with a normal `IDENTITY` neuron whose
 * inbound weights are each scaled by `1 / n` (n = inbound connection count) and
 * whose bias is unchanged — that computes the identical weighted mean plus bias
 * (Issue #3448). Existing serialised creatures keep working: this class stays
 * registered so they still deserialise, activate and compact.
 */
export class MEAN implements NeuronActivationInterface {
  public static NAME = "MEAN";
  public mutationProbability = 0;
  public readonly range: ActivationRange = new ActivationRange(
    MEAN.NAME,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );

  getName() {
    return MEAN.NAME;
  }

  activate(neuron: Neuron) {
    let sum = 0;

    const state = neuron.creature.state;
    const toList = neuron.creature.inwardConnections(neuron.index);
    const len = toList.length;
    for (let i = 0; i < len; i++) {
      const { from, weight } = toList[i];
      const fromActivation = state.activations[from];

      sum += fromActivation * weight;
    }

    const value = limitValue(sum / len);

    return value + neuron.bias;
  }

  activateAndTrace(neuron: Neuron) {
    const activation = this.activate(neuron);

    const state = neuron.creature.state;
    const toList = neuron.creature.inwardConnections(neuron.index);
    for (let i = toList.length; i--;) {
      const { from, to } = toList[i];
      const cs = state.connection(
        from,
        to,
      );
      cs.used = true;
    }

    return activation;
  }

  /**
   * @deprecated No longer used. A normal neural network can mimic the behavior of this activation.
   * @param _neuron
   * @param _requestedActivation
   * @param _discoverMap
   */
  record(
    _neuron: Neuron,
    _requestedActivation: number,
    _discoverMap: Map<number, DiscoverRecord>,
  ): void {
  }
}
