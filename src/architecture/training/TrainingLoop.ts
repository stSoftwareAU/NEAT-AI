/**
 * TrainingLoop.ts — What a training run hands to the teardown phase.
 *
 * Issue #4240: the TypeScript training loop that lived here was deleted; the
 * Rust trainer runs every epoch, and `RustTrainDirBridge.ts` packages its
 * result as a {@link TrainingLoopResult}.
 */

import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";

/**
 * Outcome of the training run, ready to be handed to the teardown phase.
 */
export interface TrainingLoopResult {
  iteration: number;
  bestError: number;
  bestCreatureJSON: CreatureExport;
  /** The Rust trainer's trace: only the genes it accumulated. */
  bestTraceJSON: CreatureTrace;
  timedOut: boolean;
}
