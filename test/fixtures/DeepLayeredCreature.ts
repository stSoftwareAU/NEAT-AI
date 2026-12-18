/** Deep, wide layered creature whose input-to-output path count grows exponentially (Issue #4280). */
import { Creature } from "@creature";
import type { NeuronExport } from "@architecture/NeuronInterfaces.ts";
import type { SynapseExport } from "@architecture/SynapseInterfaces.ts";

export function makeDeepLayeredCreature(
  options: {
    width?: number;
    layers?: number;
    fanIn?: number;
    squash?: string;
  } = {},
): Creature {
  const width = options.width ?? 30;
  const layers = options.layers ?? 20;
  const fanIn = options.fanIn ?? 6;
  const squash = options.squash ?? "IDENTITY";
  const neurons: NeuronExport[] = [];
  const synapses: SynapseExport[] = [];
  for (let layer = 1; layer <= layers; layer++) {
    for (let j = 0; j < width; j++) {
      neurons.push({
        type: "hidden",
        uuid: `L${layer}-n${j}`,
        squash,
        bias: 0,
      });
      for (let k = 0; k < fanIn; k++) {
        const x = (j + k) % width;
        synapses.push({
          fromUUID: layer === 1 ? `input-${x}` : `L${layer - 1}-n${x}`,
          toUUID: `L${layer}-n${j}`,
          weight: 1,
        });
      }
    }
  }
  neurons.push({
    type: "output",
    uuid: "output-0",
    squash: "IDENTITY",
    bias: 0,
  });
  for (let j = 0; j < width; j++) {
    synapses.push({
      fromUUID: `L${layers}-n${j}`,
      toUUID: "output-0",
      weight: 1,
    });
  }

  const creature = Creature.fromJSON({
    input: width,
    output: 1,
    neurons,
    synapses,
  });
  creature.validate();
  return creature;
}
