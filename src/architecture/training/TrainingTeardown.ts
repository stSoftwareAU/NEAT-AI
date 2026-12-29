/**
 * TrainingTeardown.ts — Post-training teardown phase.
 *
 * Live-creature adapter for Rust's finalisation plan. Applies core operations
 * through the production WASM bundle and returns the selected result.
 */

import { blue } from "@std/fmt/colors";
import { Creature } from "@creature";
import { WasmRequestError } from "@errors/WasmRequestError.ts";
import { getLogger } from "@utils/Logger.ts";
import { compactUnused } from "@compact/CompactUnused.ts";
import { ageNewbornGrace } from "@architecture/NewbornGrace.ts";
import { selectCompactVariant } from "@compact/CompactVariants.ts";
import { validateOrDiagnose } from "@utils/Diagnostics.ts";
import {
  dropSyntheticProbes,
  removeSyntheticSynapses,
} from "@propagate/RemoveSyntheticSynapses.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import type { BackPropagationArguments } from "@propagate/BackPropagation.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import type { TrainingLoopResult } from "@architecture/training/TrainingLoop.ts";
import {
  type FinalisationStage,
  trainingAlignTrace,
  trainingFinalisationStep,
} from "@architecture/training/RustTrainingPolicy.ts";

/** The unbounded synchronous stages of finalisation; production always uses the real ones. */
const realStages = {
  finaliseExactZero,
  compactUnused,
  removeSyntheticSynapses,
};
let stages = realStages;

/**
 * Test seam (Issue #4394): replace stages so a test can charge them to a fake
 * clock. Pass nothing to restore.
 */
export function __setFinalisationStagesForTests(
  overrides: Partial<typeof realStages> = {},
): void {
  stages = { ...realStages, ...overrides };
}

/**
 * Re-align a trace to the cleaned creature (Issue #3873). Rust chooses the
 * rows that survive (`training.alignTrace`); they are applied here to the
 * original objects, so no weight or trace state crosses the boundary.
 */
export function alignTrace(
  creatureExport: CreatureExport,
  trace: CreatureTrace,
): CreatureTrace {
  const rows = trainingAlignTrace(creatureExport, trace);

  return {
    ...trace,
    // Training can change a squash (e.g. IF → IDENTITY) or a bias, which the
    // trace must reflect.
    neurons: rows.neurons.map(({ row, creatureRow }) => {
      const { squash, bias } = creatureExport.neurons[creatureRow];
      return { ...trace.neurons[row], squash, bias };
    }),
    synapses: rows.synapses.map(({ row, untyped }) => {
      if (!untyped) return trace.synapses[row];
      const { type: _stripped, ...rest } = trace.synapses[row];
      return rest;
    }),
  };
}

/**
 * Prune synthetic synapses from the creature and return the trace re-aligned
 * to the cleaned topology.
 */
export function pruneSyntheticSynapses(
  creature: Creature,
  bestTraceJSON: CreatureTrace,
  syntheticKeys: Set<string> | undefined,
  plankConstant: number,
  remove: (
    creature: Creature,
    syntheticKeys: Set<string>,
    plankConstant: number,
  ) => unknown = stages.removeSyntheticSynapses,
): CreatureTrace {
  if (!syntheticKeys || syntheticKeys.size === 0) return bestTraceJSON;

  // Issue #1923: Remove synthetic synapses after training completes.
  remove(creature, syntheticKeys, plankConstant);
  // Invalidate caches after structural change.
  creature.clearState();

  return alignTrace(creature.exportJSON(), bestTraceJSON);
}

/**
 * The result without a compacted copy. One training round has completed, so
 * newborn grace ages on the creature and the trace (Issue #3970).
 */
function withoutCompactedCopy(
  creature: Creature,
  loop: TrainingLoopResult,
  trace: CreatureTrace,
  ID: string,
): TrainingResult {
  ageNewbornGrace(creature);
  ageNewbornGrace(trace);
  return {
    ID,
    iteration: loop.iteration,
    error: loop.bestError,
    trace,
    compact: undefined,
  };
}

/**
 * Finalise a run stopped by its deadline (Issue #4394). Exact-zero
 * finalisation and compaction are synchronous and uninterruptible, so on a
 * large creature any one of them can overrun the watchdog grace: none runs.
 * Untrained synthetic probes are disconnected and the trace re-aligned. An
 * edge left at exact zero is finalised later by the main loop's mutation
 * (`src/creature/CreatureMutation.ts`) and breeding
 * (`src/architecture/Offspring.ts`) passes.
 */
export function finaliseDeadlineStopped(
  creature: Creature,
  loop: TrainingLoopResult,
  plankConstant: number,
  syntheticKeys: Set<string> | undefined,
  ID: string,
): TrainingResult {
  const bestTraceJSON = pruneSyntheticSynapses(
    creature,
    loop.bestTraceJSON,
    syntheticKeys,
    plankConstant,
    dropSyntheticProbes,
  );
  return withoutCompactedCopy(creature, loop, bestTraceJSON, ID);
}

/**
 * The result for a stopped run that trained nothing (Issue #4394): the input
 * creature, with every synthetic probe disconnected. Newborn grace does not
 * age, as no training round completed.
 */
export function returnInputCreature(
  creature: Creature,
  syntheticKeys: Set<string> | undefined,
  outcome: Pick<TrainingResult, "ID" | "iteration" | "error">,
): TrainingResult {
  dropSyntheticProbes(creature, syntheticKeys, Infinity);
  return { ...outcome, trace: creature.traceJSON(), compact: undefined };
}

/**
 * Finalise training: prune synthetic synapses, compact, and package the final
 * result. The creature already holds the trainer's best weights.
 *
 * `expired` says whether the task's deadline has passed. It is asked before
 * each unbounded stage (Issue #4489): once it has, no further
 * stage starts and the trained creature is returned as it stands.
 */
export function finaliseTraining(
  creature: Creature,
  loop: TrainingLoopResult,
  backPropConfig: BackPropagationArguments,
  feedbackLoop: boolean,
  syntheticKeys: Set<string> | undefined,
  ID: string,
  expired: () => boolean,
): TrainingResult {
  let bestTraceJSON = loop.bestTraceJSON;
  let compact: Creature | undefined;
  let compactWasAged = false;
  let ageCompact = false;
  let after: FinalisationStage = "start";
  let refused = false;
  for (;;) {
    const plan = trainingFinalisationStep(
      after,
      expired(),
      !!syntheticKeys?.size,
      !!compact,
      refused,
      compactWasAged,
    );
    const { next } = plan;
    switch (next) {
      case "stopped":
        getLogger().info(
          `Training ${
            blue(ID)
          } deadline passed during finalisation; returning the trained weights without a compacted copy`,
        );
        return after === "start"
          ? finaliseDeadlineStopped(
            creature,
            { ...loop, bestTraceJSON },
            backPropConfig.plankConstant,
            syntheticKeys,
            ID,
          )
          : withoutCompactedCopy(creature, loop, bestTraceJSON, ID);
      case "finish":
        ageCompact = plan.ageCompact;
        break;
      case "prune":
        bestTraceJSON = pruneSyntheticSynapses(
          creature,
          bestTraceJSON,
          syntheticKeys,
          backPropConfig.plankConstant,
        );
        after = next;
        continue;
      case "exactZero":
        stages.finaliseExactZero(creature);
        after = next;
        continue;
      case "validate":
        compact = validateAndRepairCompact(compact);
        after = next;
        continue;
      case "compactUnused":
      case "compactVariants":
        try {
          if (next === "compactUnused") {
            compact = stages.compactUnused(
              bestTraceJSON,
              backPropConfig.plankConstant,
            );
            compactWasAged = compact !== undefined;
          } else {
            compact = selectCompactVariant(
              Creature.fromJSON(bestTraceJSON).compactVariants(feedbackLoop),
            );
          }
        } catch (error) {
          if (!(error instanceof WasmRequestError)) throw error;
          getLogger().warn(
            `[training-compaction] task=${ID} request refused; retaining trained result without compacted copy: ${error.message}`,
          );
          compact = undefined;
          refused = true;
        }
        after = next;
        continue;
      default:
        throw new Error(`Unknown training finalisation stage: ${next}`);
    }
    break;
  }

  // Issue #3970: one training round has completed, so every protected newborn
  // spends one round of its grace budget on the two lineages that leave here.
  // The compacted copy is aged inside `compactUnused`; without this the
  // trained (uncompacted) creature would carry its tag forever and its newborn
  // would be exempt from compaction for the rest of the run.
  ageNewbornGrace(creature);
  ageNewbornGrace(bestTraceJSON);
  // Issue #3970: the `compactVariants` fallback lineage is a third creature
  // leaving this function. Without this it would keep the un-decremented
  // budget its siblings just spent, and a "1 round" grace would mean "exempt
  // from compaction forever" on that lineage.
  if (ageCompact && compact) ageNewbornGrace(compact);

  return {
    ID,
    iteration: loop.iteration,
    error: loop.bestError,
    trace: bestTraceJSON,
    compact: compact ? compact.exportJSON() : undefined,
  };
}

/**
 * Issue #3383: guard the compact creature returned to the evolution loop.
 *
 * Validates the compacted creature and, on failure, repairs it in place via
 * {@link validateOrDiagnose} (which runs `fix()` and re-validates, throwing
 * with full producer context if the creature is unrecoverable). This mirrors
 * the guard the primary {@link compactUnused} path already applies, closing the
 * gap where the {@link selectCompactVariant} fallback returned an unvalidated
 * creature. A constant neuron left with no outward connection is pruned by
 * `fix()`, so the failure can never surface non-deterministically as a
 * `NO_OUTWARD_CONNECTIONS` throw when the result is deserialised downstream.
 *
 * @param compact - The compacted creature (or `undefined` when no compaction
 *   occurred).
 * @returns The same creature reference, now guaranteed valid, or `undefined`.
 */
export function validateAndRepairCompact(
  compact: Creature | undefined,
): Creature | undefined {
  if (compact) {
    validateOrDiagnose(
      compact,
      "finaliseTraining:compact",
      compact.forwardOnly ? { forwardOnly: true } : undefined,
    );
  }
  return compact;
}
