/**
 * The kinds of change that discovery makes to a creature.
 *
 * Rust makes the changes, in `neat-ai/src/discovery/construction/`.
 *
 * @module DiscoveryCandidates
 */

export type DiscoveryChangeType =
  | "add-synapses"
  | "add-neurons"
  | "coordinated-structural"
  | "remove-synapse"
  | "remove-neuron"
  | "remove-low-impact"
  | "cache-informed-removal"
  | "change-squash"
  | "combo-add-remove"
  | "combo-add-change"
  | "combo-all"
  | "combo-best-of-category"
  | "combo-successful";

/** Details of a discovered neuron for logging/debugging. */
export interface DiscoveredNeuronDetails {
  /** Short ID of the newly added hidden neuron (from creature after adding). */
  addedNeuronShortID?: string;
  /** Stable wire-format source endpoint. */
  fromNeuronUuid: string;
  /** Stable wire-format target endpoint. */
  toNeuronUuid: string;
  /** Incoming weight (source -> new neuron). */
  incomingWeight: number;
  /** Outgoing weight (new neuron -> target). */
  outgoingWeight: number;
  /** Bias of the new neuron. */
  bias: number;
  /** Activation function (squash) of the new neuron. */
  squash: string;
}
