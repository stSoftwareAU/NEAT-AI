import type { Creature } from "@creature";
import type {
  CandidateHarmfulNeuron,
  CandidateSquash,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureTypes.ts";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { callNeatAiAsync } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** What `neat-ai/src/discovery/squash_analysis.rs` found. */
export interface SquashFindings {
  /** The neurons that would do better with another activation function. */
  candidates: CandidateSquash[];
  /** The neurons whose error is beyond reason, the worst first. */
  harmful: CandidateHarmfulNeuron[];
  /** Whether the deadline came before every neuron was done. */
  cutShort: boolean;
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
}

/**
 * Looks for better activation functions in what discovery recorded. This
 * thread goes on in the meantime.
 *
 * @param recording - The Parquet file.
 * @param neurons - The UUIDs of the neurons to look at.
 * @param deadline - When to stop, in milliseconds since 1970.
 */
export function analyseSquashes(
  creature: Creature,
  recording: string,
  neurons: string[],
  deadline: number,
): Promise<SquashFindings> {
  return callNeatAiAsync("discovery.analyseSquashes", {
    creature: exportJSON(creature),
    activations: Array.from(creature.state.activations),
    recording,
    neurons,
    deadline,
    seed: seedForElsewhere(),
  });
}
