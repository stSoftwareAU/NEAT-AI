import type { Creature } from "@creature";
import { depthPerNeuron } from "@propagate/GradientDepthProbe.ts";

/** The neurons at each depth, by index. */
export function depthLayers(creature: Creature): Map<number, number[]> {
  const layers = new Map<number, number[]>();
  depthPerNeuron(creature).forEach((depth, index) => {
    const layer = layers.get(depth);
    if (layer) layer.push(index);
    else layers.set(depth, [index]);
  });
  return layers;
}
