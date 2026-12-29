/**
 * TrainingTeardown.ts — Post-training teardown phase.
 *
 * Issue #2399: Extracted from Training.ts. Prunes synthetic synapses, aligns
 * the trace to the pruned topology, and compacts the final creature.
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
  type TrainingAlignSynapse,
  trainingAlignTrace,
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
  const identity = (
    { fromUUID, toUUID, type }: TrainingAlignSynapse,
  ): TrainingAlignSynapse => ({ fromUUID, toUUID, type });
  const rows = trainingAlignTrace(
    {
      neurons: creatureExport.neurons.map((n) => n.uuid ?? null),
      synapses: creatureExport.synapses.map(identity),
    },
    {
      neurons: trace.neurons.map((n) => n.uuid ?? null),
      synapses: trace.synapses.map(identity),
    },
  );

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
 * Untrained synthetic probes are disconnected
 * and the trace re-aligned. An edge left at exact zero is finalised later by
 * the main loop's mutation (`src/creature/CreatureMutation.ts`) and breeding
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
 * each unbounded stage after the first (Issue #4489): once it has, no further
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
  const bestTraceJSON = pruneSyntheticSynapses(
    creature,
    loop.bestTraceJSON,
    syntheticKeys,
    backPropConfig.plankConstant,
  );

  const pastDeadline = (): TrainingResult => {
    getLogger().info(
      `Training ${
        blue(ID)
      } deadline passed during finalisation; returning the trained weights without a compacted copy`,
    );
    return withoutCompactedCopy(creature, loop, bestTraceJSON, ID);
  };
  // The synthetic prune, when there was one, was the first stage.
  if (syntheticKeys?.size && expired()) return pastDeadline();

  // Issue #4268: the Rust trainer's weight update is committed by now, and an
  // update can leave an edge arithmetically at exact zero (or at zero due to f32
  // underflow). Finalise the trained creature once through core's narrow
  // `exactZero` mode, which owns the zero prune, its role/aggregate/
  // last-inbound guards, and the fixed-point orphan cleanup. It runs after
  // the synthetic prune because `syntheticKeys` is keyed by runtime indices,
  // which a structural finalisation can shift; the synthetic prune itself
  // marks its zeroed edges as probes. A refusal throws `TopologyError`; there
  // is no TS fallback.
  stages.finaliseExactZero(creature);

  let compact: Creature | undefined;
  let compactWasAged = false;
  try {
    if (expired()) return pastDeadline();
    compact = stages.compactUnused(
      bestTraceJSON,
      backPropConfig.plankConstant,
    );
    // Issue #3970: `compactUnused` spends a grace round on the copy it returns.
    // The `compactVariants` fallback below does not, so record which lineage
    // produced `compact` and spend the round explicitly when it did not.
    compactWasAged = compact !== undefined;
    if (!compact) {
      if (expired()) return pastDeadline();
      // Issue #3037: select the best of the safe + aggressive compaction
      // candidates (the safe variant is the floor; identical variants dedupe).
      compact = selectCompactVariant(
        Creature.fromJSON(bestTraceJSON).compactVariants(feedbackLoop),
      );
    }
  } catch (error) {
    // Optional compaction must not discard completed training on a rejected
    // request. This retains the trained result; it runs no replacement graph
    // algorithm. Missing WASM, malformed responses and other faults propagate.
    if (!(error instanceof WasmRequestError)) throw error;
    getLogger().warn(
      `[training-compaction] task=${ID} request refused; retaining trained result without compacted copy: ${error.message}`,
    );
    return withoutCompactedCopy(creature, loop, bestTraceJSON, ID);
  }

  // Issue #3383: validate (and repair) the compact creature before it is
  // serialised into the worker result. `compactUnused` already guards its own
  // output, but the `compactVariants` fallback above loads its result with
  // validation disabled, so a constant neuron stranded with no outward
  // connection could otherwise reach `Creature.fromJSON` in
  // `processCompletedResults` and throw `NO_OUTWARD_CONNECTIONS`
  // non-deterministically on load. Repair it — or fail loudly at the producer —
  // rather than letting the fault surface downstream on deserialisation.
  compact = validateAndRepairCompact(compact);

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
  if (!compactWasAged && compact) ageNewbornGrace(compact);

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
