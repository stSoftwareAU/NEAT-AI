/**
 * @module
 *
 * Marker type for the scalar activations (every registered activation except
 * the aggregates `MAXIMUM`, `MINIMUM` and `IF`). The scalar maths (squash,
 * derivative, unSquash, calculateError) lives in neat-core and is called through
 * `@wasm/ActivationMethods.ts` by name; the class carries only identity, range
 * and registry metadata from `AbstractActivationInterface`.
 */

import type { AbstractActivationInterface } from "@methods/activations/AbstractActivationInterface.ts";

export type ActivationInterface = AbstractActivationInterface;
