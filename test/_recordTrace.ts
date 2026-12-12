/**
 * Test fixture: after `activateAndTrace`, record each neuron's activation into
 * its trace state (count and minimum, maximum and total activation) from the
 * forward activations.
 *
 * Compaction tests use it to build a trace now that the TypeScript
 * backpropagation, which used to record these, is gone (Issue #4240). It is a
 * superset of what the Rust trainer records (it counts every non-input,
 * non-constant neuron on each call) and does not model the trainer.
 */
import type { Creature } from "@creature";

export function recordTrace(creature: Creature): void {
  const activations = creature.state.activations;
  for (let i = 0; i < creature.neurons.length; i++) {
    const type = creature.neurons[i].type;
    if (type === "input" || type === "constant") continue;
    const state = creature.state.node(i);
    state.count++;
    state.traceActivation(activations[i]);
  }
}
