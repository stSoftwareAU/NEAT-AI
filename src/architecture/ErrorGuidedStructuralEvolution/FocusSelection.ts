import type { Creature } from "@creature";
import type { RemovalCandidate } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type { FocusSelectionMode } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { callNeatAiAsync } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** What the choice is made from. */
export interface FocusSelectionRequest {
  creature: Creature;
  /** The Parquet file with the recording. */
  recording: string;
  /** The absolute error of each neuron, over the whole recording, by UUID. */
  recordedErrors: Record<string, number>;
  /** How many neurons to choose. */
  count: number;
  costOfGrowth: number;
  /** Where to write down how they were chosen. */
  folder: string;
  discoveryID: string;
  /** How many choices were made before, if this is not the first. */
  retry?: number;
}

/** What `neat-ai/src/discovery/focus.rs` chose. */
export interface ChosenFocus {
  mode: FocusSelectionMode;
  reason: string;
  /** In the order that they were drawn. */
  neurons: { uuid: string; weight?: number }[];
  totalWeight?: number;
  weightConcentrationRatio?: number;
  /** Neurons that the creature may do without. */
  removals: RemovalCandidate[];
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
}

/**
 * Draws the neurons that an analysis looks at, by how much of the error each
 * could take away. This thread goes on in the meantime.
 */
export function selectFocusNeurons(
  { creature, ...request }: FocusSelectionRequest,
): Promise<ChosenFocus> {
  return callNeatAiAsync("discovery.selectFocusNeurons", {
    creature: exportJSON(creature),
    seed: seedForElsewhere(),
    ...request,
  });
}

/** Tells whether two analyses look at the same neurons. */
export function focusSelectionKey(focusList: readonly number[]): string {
  return focusList.join("|");
}
