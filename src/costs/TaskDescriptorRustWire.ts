/**
 * Wire/FFI mapper that converts the internal snake_case {@link TaskDescriptor}
 * (Issue #2786) into the PascalCase shape NEAT-AI-Discovery expects on the
 * `recordDiscovery` / `analyzeParallel` FFI boundary (Issue #3012).
 *
 * NEAT-AI-Discovery deserialises a Rust `TaskDescriptor` with camelCase field
 * names (`targetTopology`, `targetRange`, `outputSquashFamily`, `numOutputs`)
 * and PascalCase enum variants (`Unbounded`, `BoundedUnipolar`, …). Forwarding
 * the internal descriptor unchanged makes Rust fail with
 * `unknown variant 'unbounded'`, so every payload crossing the FFI boundary
 * must be mapped through {@link taskDescriptorToRustWire} first.
 *
 * NEAT-AI-core gives both sets of words (Issue #4487). This module adds the
 * output count.
 */

import { costFacts, type TaskDescriptor } from "@costs/CostTaskDescriptor.ts";

/** PascalCase target topology accepted by NEAT-AI-Discovery. */
export type RustWireTopology =
  | "Independent"
  | "Simplex"
  | "Margin"
  | "OneHot"
  | "Unknown";

/** PascalCase target range accepted by NEAT-AI-Discovery. */
export type RustWireRange =
  | "Unbounded"
  | "Positive"
  | "Unit"
  | "SignedUnit";

/** PascalCase output squash family accepted by NEAT-AI-Discovery. */
export type RustWireSquashFamily =
  | "Unbounded"
  | "Positive"
  | "BoundedUnipolar"
  | "BoundedBipolar"
  | "Any";

/**
 * The exact `taskDescriptor` shape sent across the FFI boundary. Field names
 * and enum casing match the Rust `TaskDescriptor` struct in
 * NEAT-AI-Discovery (`src/analysis/task_descriptor.rs`).
 *
 * Note: the internal `costName` is deliberately **not** present on the wire —
 * Rust has no such field and a custom cost's real name must never leak.
 */
export interface RustWireTaskDescriptor {
  readonly targetTopology: RustWireTopology;
  readonly targetRange: RustWireRange;
  readonly outputSquashFamily: RustWireSquashFamily;
  readonly numOutputs: number;
}

/**
 * Maps an internal {@link TaskDescriptor} to the PascalCase wire shape Discovery
 * deserialises, attaching `numOutputs` from the creature export.
 *
 * @param descriptor - The internal structural descriptor (Issue #2786).
 * @param numOutputs - Number of output neurons from the creature export.
 * @returns The wire descriptor with PascalCase field names and enum variants.
 */
export function taskDescriptorToRustWire(
  descriptor: TaskDescriptor,
  numOutputs: number,
): RustWireTaskDescriptor {
  const safeNumOutputs = Number.isFinite(numOutputs) && numOutputs > 0
    ? Math.floor(numOutputs)
    : 0;

  return {
    ...costFacts(descriptor.costName).discovery,
    numOutputs: safeNumOutputs,
  };
}
