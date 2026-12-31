/**
 * Better first creatures than `new Creature(inputs, outputs)`, for what is known
 * about a problem (Issue #2794). Rust makes them (Issue #4653): see
 * `first_creature.rs` in NEAT-AI-core for how it chooses.
 */

import { Creature } from "@creature";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { callNeatAiForCreatures } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** Inclusive numeric range, e.g. `{ min: -1, max: 1 }`. */
export interface NumericRange {
  min: number;
  max: number;
}

/**
 * Problem metadata for {@link creatureForProblem}.
 *
 * Only `inputs` and `outputs` are required. Every other field is an
 * optional hint that lets the factory make a smarter seed without needing
 * to scan the data.
 */
export interface ProblemSpec {
  /** Number of observation features (input neurons). */
  inputs: number;
  /** Number of output neurons. */
  outputs: number;
  /**
   * Cost / task name (e.g. `"MSE"`, `"CROSS_ENTROPY"`,
   * `"BINARY_CROSS_ENTROPY"`, `"HINGE"`). When omitted, the factory falls
   * back to the regression defaults (linear output, no bias).
   */
  cost?: string;
  /** The range that the inputs are in. Nothing depends on it yet. */
  inputRange?: NumericRange;
  /**
   * Declared output value range. When the cost has no built-in output
   * pairing (regression costs like MSE) and the range is bounded
   * symmetrically (≈ `[-1, 1]`), the factory picks TANH; otherwise it
   * picks the linear IDENTITY activation.
   */
  outputRange?: NumericRange;
  /**
   * Optional override for hidden-layer width. When omitted the factory
   * derives capacity from `(inputs, outputs)` using Heaton's rule for
   * small problems and the geometric mean for high-dimensional ones.
   */
  hiddenCapacity?: number;
  /**
   * Optional override for hidden-neuron squash. When omitted the factory
   * defaults to `"RELU"`, which composes well with He initialisation.
   */
  hiddenSquash?: string;
  /**
   * Whether feedback / recurrent topology is allowed. Mirrors
   * `CreatureOptions.feedbackEnabled`; defaults to forward-only.
   */
  feedbackEnabled?: boolean;
  /**
   * Optional seed warm-up length (generations). When set, the factory
   * writes a `warmupGenerations` creature tag so evolution can defer
   * structural pruning and squash changes until weights/biases align.
   */
  warmupGenerations?: number;
}

/** Options for {@link creatureForDataset}. */
export interface DatasetFactoryOptions {
  /** Cost / task name (see {@link ProblemSpec.cost}). */
  cost?: string;
  /** Declared input value range; identical semantics to {@link ProblemSpec.inputRange}. */
  inputRange?: NumericRange;
  /** Declared output value range; identical semantics to {@link ProblemSpec.outputRange}. */
  outputRange?: NumericRange;
  /** Hidden-layer width override. */
  hiddenCapacity?: number;
  /** Hidden-neuron squash override. */
  hiddenSquash?: string;
  /** Whether feedback / recurrent topology is allowed. */
  feedbackEnabled?: boolean;
  /** Seed warm-up length; see {@link ProblemSpec.warmupGenerations}. */
  warmupGenerations?: number;
}

/**
 * A creature with one hidden layer, whose width, squashes and size of weights suit
 * the problem.
 *
 * @example
 * ```ts
 * const seed = creatureForProblem({
 *   inputs: 3000,
 *   outputs: 1,
 *   cost: "MSE",
 *   outputRange: { min: -1, max: 1 },
 * });
 * // A hidden layer of 55 neurons, and a TANH output.
 * ```
 *
 * @throws TopologyError when no such creature can be made, such as one with an
 *   `IF` that hears fewer than three neurons.
 */
export function creatureForProblem(spec: ProblemSpec): Creature {
  return first("creature.forProblem", { ...spec });
}

/**
 * Like {@link creatureForProblem}, after a look at the records.
 *
 * An output that is an `IDENTITY` starts with the mean of what the records want of
 * it as its bias. An input that is the same in every record gets no connections, or
 * with a warm-up ones that weigh nothing.
 *
 * The records go to Rust through a folder that is gone when this returns.
 *
 * @throws ValidationError when there is no record, or one has another number of
 *   inputs or outputs than the first.
 */
export function creatureForDataset(
  records: readonly DataRecordInterface[],
  options: DatasetFactoryOptions = {},
): Creature {
  if (records.length === 0) {
    throw new ValidationError("there must be at least one record", "OTHER");
  }
  const inputs = records[0].input.length;
  const outputs = records[0].output.length;
  const data = makeDataDir([...records], records.length + 1, {
    input: inputs,
    output: outputs,
  });
  try {
    return first("creature.forDataset", { ...options, inputs, outputs, data });
  } finally {
    Deno.removeSync(data, { recursive: true });
  }
}

function first(call: string, fields: Record<string, unknown>): Creature {
  const seed = seedForElsewhere();
  const [made] = callNeatAiForCreatures(call, { ...fields, seed }).creatures;
  return Creature.fromJSON(made);
}
