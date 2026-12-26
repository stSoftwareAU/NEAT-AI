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
 * Training through a min is winner-take-all: the Rust trainer (Issue #4240)
 * sends the gradient to the single winning connection only. Tracing is
 * deliberately more generous: it still marks close runner-ups `used` through
 * `RunnerUpProximity.ts` (Issue #1874), so the links tracing keeps are a
 * superset of the links the trainer trains and compaction can never cut a link
 * that is being trained.
 */
import type { Neuron } from "@architecture/Neuron.ts";
import { ActivationRange } from "@propagate/ActivationRange.ts";
import type { NeuronFixableInterface } from "@methods/activations/NeuronFixableInterface.ts";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";

export class MINIMUM implements NeuronFixableInterface {
  public static NAME = "MINIMUM";
  public mutationProbability = 1;
  public readonly range = new ActivationRange(
    MINIMUM.NAME,
    Number.MIN_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER,
  );

  getName() {
    return MINIMUM.NAME;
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
}
