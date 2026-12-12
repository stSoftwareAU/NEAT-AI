/**
 * @module
 *
 * The `MINIMUM` aggregate squash: the neuron outputs the smallest of its
 * inbound synapse values plus its bias, instead of the weighted sum a
 * conventional activation takes. It is the mirror of `MAXIMUM.ts` and one of
 * NEAT-AI's own aggregate squashes (see `docs/ACTIVATION_FUNCTIONS.md`),
 * letting evolution express "the weakest upstream signal gates the output" as a
 * single neuron rather than a subgraph.
 *
 * Backpropagation through a min is the interesting part, and why this module is
 * large: the gradient belongs to the winning connection, but a losing
 * connection whose value sits close to the winner still receives a leaked
 * fraction (the shared runner-up proximity rule, Issue #1874). Tracing and
 * propagation must agree about that window — `RunnerUpProximity.ts` is its
 * single source of truth — or training would disconnect a synapse that is
 * still learning.
 */
import { assert } from "@std/assert";
import type { DiscoverRecord } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { Neuron } from "@architecture/Neuron.ts";
import { findActivationFunction } from "@optimize/FunctionCache.ts";
import type { InlineActivationInterface } from "@optimize/InlineActivationInterface.ts";
import type { MakeActivationFunctionInterface } from "@optimize/MakeActivationFunctionInterface.ts";
import { makeSynapsesValue } from "@optimize/makeSynapsesValue.ts";
import { ActivationRange } from "@propagate/ActivationRange.ts";
import { toValue } from "@propagate/BackPropagation.ts";
import { getOrComputeRecordValue } from "@propagate/RecordElasticity.ts";
import type { SynapseState } from "@propagate/SynapseState.ts";
import type { NeuronActivationInterface } from "@methods/activations/NeuronActivationInterface.ts";
import { runnerUpProximity } from "@methods/activations/aggregate/RunnerUpProximity.ts";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";
import { recordAggregateSelf } from "@neuron/AggregateRecord.ts";

export class MINIMUM
  implements
    NeuronActivationInterface,
    MakeActivationFunctionInterface,
    InlineActivationInterface {
  public mutationProbability = 1;

  inlineActivation(neuron: Neuron) {
    let valueList = "";

    const inwardList = neuron.creature.inwardConnections(neuron.index);
    const inwardListClone = inwardList.slice(0).sort((a, b) => a.from - b.from);
    for (let i = 0, len = inwardListClone.length; i < len; i++) {
      if (i > 0) {
        valueList += ",";
      }
      const value = makeSynapsesValue(
        inwardListClone[i],
        neuron.creature.neurons,
      );
      valueList += value;
    }
    let functionBody = `a[${neuron.index}]= Math.min(${valueList})`;

    if (neuron.bias > 0) {
      functionBody += `+${neuron.bias};\n`;
    } else if (neuron.bias < 0) {
      functionBody += `${neuron.bias};\n`;
    } else {
      functionBody += `;\n`;
    }

    return functionBody;
  }

  makeActivationFunction(
    neuron: Neuron,
    cache: {
      key: string;
      function: () => { activation: number; value: number };
    },
  ): () => {
    activation: number;
    value: number;
  } {
    let functionBody = "const a = this.activations;\n";
    functionBody += this.inlineActivation(neuron);

    functionBody += `return { activation: a[${neuron.index}], value:0 };`;

    const foundFunction = findActivationFunction(functionBody, cache);
    if (foundFunction) {
      return foundFunction;
    }

    // Dynamically create the function
    const func = new Function(
      functionBody,
    ) as () => {
      activation: number;
      value: number;
    };

    // Bind static parameters: state and squash function
    const bondedFunction = func.bind(
      neuron.creature.state,
    );
    cache.function = bondedFunction;
    return bondedFunction;
  }

  public static NAME = "MINIMUM";

  public readonly range = new ActivationRange(
    MINIMUM.NAME,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );

  getName() {
    return MINIMUM.NAME;
  }

  activate(neuron: Neuron): number {
    const fromList = neuron.creature.inwardConnections(neuron.index);
    let tmpValue = Number.POSITIVE_INFINITY;
    const state = neuron.creature.state;
    const activations = state.activations;
    for (let i = 0, len = fromList.length; i < len; i++) {
      const { from, weight } = fromList[i];
      const value = activations[from] * weight;
      if (value < tmpValue) {
        tmpValue = value;
      }
    }

    const value = tmpValue + neuron.bias;

    return this.range.limit(value);
  }

  activateAndTrace(neuron: Neuron) {
    const state = neuron.creature.state;
    let tmpValue = Number.POSITIVE_INFINITY;
    const fromList = neuron.creature.inwardConnections(neuron.index);
    let usedState: SynapseState | null = null;
    const activations = state.activations;

    // Issue #1874: Collect connection values for proximity-based usage marking.
    const connectionValues: { cs: SynapseState; value: number }[] = [];

    for (let i = 0, len = fromList.length; i < len; i++) {
      const c = fromList[i];
      const { from, weight } = c;
      const cs = state.connectionFor(c); // Issue #3089: cached state lookup
      if (cs.used === undefined) cs.used = false;

      const value = activations[from] * weight;
      connectionValues.push({ cs, value });
      if (value < tmpValue) {
        tmpValue = value;
        usedState = cs;
      }
    }

    usedState!.used = true;

    // Issue #1874: Mark close runner-up connections as used, consistent with
    // the Rust trainer's gradient leak. This prevents training from
    // disconnecting connections that receive partial gradient flow.
    if (connectionValues.length > 1) {
      for (const info of connectionValues) {
        if (info.cs === usedState) continue;
        // For MINIMUM, runner-ups are above the winner
        const distance = info.value - tmpValue;
        if (runnerUpProximity(tmpValue, distance) >= 0) {
          info.cs.used = true;
        }
      }
    }

    const value = tmpValue + neuron.bias;

    neuron.creature.state.activations[neuron.index] = value;
    return this.range.limit(value);
  }

  fix(neuron: Neuron) {
    const fromListA = neuron.creature.inwardConnections(neuron.index);
    for (let i = fromListA.length; i--;) {
      const c = fromListA[i];
      if (c.from === c.to) {
        neuron.creature.disconnect(c.from, c.to, c.type);
      }
    }

    const fromListB = neuron.creature.inwardConnections(neuron.index);

    switch (fromListB.length) {
      case 1:
        neuron.setSquash(IDENTITY.NAME);
        break;
      case 0:
        neuron.creature.makeRandomConnection(neuron.index);
        break;
    }
  }

  record(
    neuron: Neuron,
    requestedActivation: number,
    discoverMap: Map<number, DiscoverRecord>,
  ): void {
    const toList = neuron.creature.inwardConnections(neuron.index);

    const state = neuron.creature.state;

    const currentActivation = state.activations[neuron.index];
    const currentValue = toValue(neuron, currentActivation);

    let error = 0;
    if (Math.abs(requestedActivation - currentActivation) > 1e-8) {
      const targetValue = toValue(neuron, requestedActivation);

      error = targetValue - currentValue;
    }

    // Issue #3389: record this aggregate neuron's own value/error before
    // delegating the walk to the selected input path.
    recordAggregateSelf(neuron, currentValue, error, discoverMap);

    let mainValue = Number.MAX_SAFE_INTEGER;
    let mainNeuron;
    let mainWeight;
    let mainSafeZone = 0;
    for (const c of toList) {
      if (c.from === c.to) continue;

      const fromNeuron = neuron.creature.neurons[c.from];

      if (
        c.weight &&
        fromNeuron.type !== "input" &&
        fromNeuron.type !== "constant"
      ) {
        const fromActivation = state.activations[fromNeuron.index];

        const fromValue = c.weight * fromActivation;
        let safeZone = 1;
        const squash = fromNeuron.findSquash();
        if (squash.safeZoneAdjustment) {
          const rawInput = getOrComputeRecordValue(fromNeuron, discoverMap);
          safeZone = squash.safeZoneAdjustment(rawInput, error, c.weight);
        }

        if (
          fromValue < mainValue ||
          (fromValue === mainValue && safeZone > mainSafeZone)
        ) {
          mainValue = fromValue;
          mainNeuron = fromNeuron;
          mainWeight = c.weight;
          mainSafeZone = safeZone;
        }
      }
    }
    if (mainNeuron) {
      assert(mainWeight, "mainWeight not found");
      if (mainSafeZone <= 1e-12) {
        // Fully blocked: don't force recursion through an immovable min path.
        return;
      }
      const targetFromValue = mainValue + error;

      const targetFromActivation = targetFromValue / mainWeight;
      mainNeuron.record(
        targetFromActivation,
        discoverMap,
      );
    }
  }
}
