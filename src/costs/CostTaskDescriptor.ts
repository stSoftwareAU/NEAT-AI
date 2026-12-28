/**
 * Pure mapping from a configured cost name to the {@link TaskDescriptor} that
 * NEAT-AI sends to Discovery (Issue #2786).
 *
 * The descriptor captures only the *structural shape* a cost imposes on the
 * output layer — never the cost's implementation. Built-in costs map to their
 * canonical descriptor; any custom JS cost or unrecognised name collapses to
 * the {@link OTHER_COST_NAME} sentinel with a neutral descriptor.
 *
 * > [!IMPORTANT]
 * > The real name of a custom cost is **never** emitted. Returning the custom
 * > name would imply structure Discovery cannot rely on, so unrecognised names
 * > are always reported as `OTHER`.
 *
 * NEAT-AI-core's `cost_facts` holds the table (Issue #4487). The wire shape is
 * in `TaskDescriptorRustWire.ts`.
 */

import type { BuiltInCostName } from "@costs/BuiltInCost.ts";
import type { RustWireTaskDescriptor } from "@costs/TaskDescriptorRustWire.ts";
import "@wasm/WasmAutoInit.ts";
import { wasmCostFacts } from "@wasm/WasmStandaloneFunctions.ts";

/** Sentinel cost name emitted for any custom JS / unrecognised cost. */
export const OTHER_COST_NAME = "OTHER";

/**
 * Topology the cost imposes across the output neurons.
 *
 * - `independent` — outputs scored element-wise, no cross-output coupling.
 * - `simplex` — outputs form a probability distribution that sums to one.
 * - `margin` — a signed decision margin (e.g. hinge loss).
 * - `one_hot` — exactly one output is the correct class.
 * - `unknown` — structure cannot be inferred (custom costs).
 */
export type CostTopology =
  | "independent"
  | "simplex"
  | "margin"
  | "one_hot"
  | "unknown";

/**
 * Numeric range the cost expects target/output values to occupy.
 *
 * - `unbounded` — any real value.
 * - `positive` — non-negative values.
 * - `unit` — the closed interval [0, 1].
 * - `signed_unit` — the closed interval [-1, 1].
 */
export type CostRange =
  | "unbounded"
  | "positive"
  | "unit"
  | "signed_unit";

/**
 * Family of output squash the cost is compatible with.
 *
 * - `unbounded` — linear / identity-style outputs.
 * - `positive` — non-negative outputs (e.g. softplus, relu).
 * - `bounded_unipolar` — outputs in [0, 1] (e.g. sigmoid, softmax).
 * - `bounded_bipolar` — outputs in [-1, 1] (e.g. tanh).
 * - `any` — no compatibility constraint (custom costs).
 */
export type OutputSquashFamily =
  | "unbounded"
  | "positive"
  | "bounded_unipolar"
  | "bounded_bipolar"
  | "any";

/**
 * Canonical cost name carried in a descriptor. This is always a built-in name,
 * the additional `BINARY_CROSS_ENTROPY` built-in, or the `OTHER` sentinel —
 * never the real name of a custom cost.
 */
export type DescriptorCostName =
  | BuiltInCostName
  | "BINARY_CROSS_ENTROPY"
  | typeof OTHER_COST_NAME;

/** Structural descriptor of a cost, sent to Discovery. */
export interface TaskDescriptor {
  /** Canonical/sanitised cost name; `OTHER` for custom or unknown costs. */
  readonly costName: DescriptorCostName;
  /** Topology the cost imposes across outputs. */
  readonly topology: CostTopology;
  /** Numeric range the cost expects. */
  readonly range: CostRange;
  /** Output squash family the cost is compatible with. */
  readonly outputSquashFamily: OutputSquashFamily;
}

/**
 * Neutral descriptor returned for any custom JS cost or unrecognised name. It
 * deliberately carries no information that would imply structure Discovery
 * cannot rely on, and never embeds the real custom name.
 */
export const OTHER_TASK_DESCRIPTOR: TaskDescriptor = Object.freeze({
  costName: OTHER_COST_NAME,
  topology: "unknown",
  range: "unbounded",
  outputSquashFamily: "any",
});

/** What core knows about a cost. */
export interface CostFacts extends TaskDescriptor {
  /** The dataset's error is the root of the records' mean, not the mean. */
  readonly rootOfMean: boolean;
  /** The Rust engines can weight this cost per output. */
  readonly acceptsOutputWeights: boolean;
  /** The same descriptor in the words NEAT-AI-Discovery reads. */
  readonly discovery: Omit<RustWireTaskDescriptor, "numOutputs">;
}

/** Core's facts about a cost; the neutral `OTHER` facts for an unknown name. */
export function costFacts(costName: string): CostFacts {
  return JSON.parse(wasmCostFacts(costName));
}

/**
 * Maps a configured cost name to its {@link TaskDescriptor}.
 *
 * Built-in costs map to their canonical descriptor. Any custom JS cost or
 * unrecognised name returns {@link OTHER_TASK_DESCRIPTOR} — the input string is
 * never reflected back, so a custom cost's real name cannot leak to Discovery.
 *
 * The returned descriptor is frozen.
 *
 * @param costName - The configured cost name (built-in or custom).
 * @returns The canonical descriptor, or the neutral `OTHER` descriptor.
 */
export function costNameToTaskDescriptor(costName: string): TaskDescriptor {
  if (typeof costName !== "string") return OTHER_TASK_DESCRIPTOR;
  const facts = costFacts(costName);
  return Object.freeze({
    costName: facts.costName,
    topology: facts.topology,
    range: facts.range,
    outputSquashFamily: facts.outputSquashFamily,
  });
}
