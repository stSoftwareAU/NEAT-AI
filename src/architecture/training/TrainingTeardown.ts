/**
 * TrainingTeardown.ts — Post-training teardown phase.
 *
 * Issue #2399: Extracted from Training.ts. Applies the best creature
 * snapshot back, prunes synthetic synapses, filters trace data to match
 * the pruned topology, and compacts the final creature.
 */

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
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import type { SynapseTrace } from "@architecture/SynapseInterfaces.ts";
import type { BackPropagationArguments } from "@propagate/BackPropagation.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import type { TrainingLoopResult } from "@architecture/training/TrainingLoop.ts";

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
 * Re-align a trace to the cleaned creature's synapse
 * roles (Issue #3873).
 *
 * `cleanedRolesByPair` maps `"fromUUID->toUUID"` to the roles that pair still
 * carries (`""` for the untyped role). A trace row is kept when its role is
 * still there; when the cleaned pair is untyped the first matching row is
 * kept with its `type` key removed rather than dropped — an `IF` → `IDENTITY`
 * downgrade strips the role but must not orphan the source neuron. Extra
 * roles on a coalesced pair, and pairs the clean-up removed, are dropped.
 */
export function syncTraceSynapseRoles(
  traceSynapses: readonly SynapseTrace[],
  cleanedRolesByPair: ReadonlyMap<string, ReadonlySet<string>>,
): SynapseTrace[] {
  const kept: SynapseTrace[] = [];
  const usedUntypedPairs = new Set<string>();

  for (const synapse of traceSynapses) {
    if (
      typeof synapse.fromUUID !== "string" ||
      typeof synapse.toUUID !== "string"
    ) {
      continue;
    }
    const pair = `${synapse.fromUUID}->${synapse.toUUID}`;
    const roles = cleanedRolesByPair.get(pair);
    if (!roles) continue;

    const role = synapse.type ?? "";
    if (roles.has(role)) {
      kept.push(synapse);
      continue;
    }
    if (!roles.has("") || usedUntypedPairs.has(pair)) continue;

    usedUntypedPairs.add(pair);
    const { type: _stripped, ...rest } = synapse;
    kept.push(rest);
  }
  return kept;
}

/**
 * Prune synthetic synapses from the creature and re-align the trace
 * snapshot so it matches the cleaned topology.
 *
 * Returns the (possibly updated) best creature and trace JSON.
 */
export function pruneSyntheticSynapses(
  creature: Creature,
  bestCreatureJSON: CreatureExport,
  bestTraceJSON: CreatureTrace,
  syntheticKeys: Set<string> | undefined,
  plankConstant: number,
  remove: (
    creature: Creature,
    syntheticKeys: Set<string>,
    plankConstant: number,
  ) => unknown = stages.removeSyntheticSynapses,
): { bestCreatureJSON: CreatureExport; bestTraceJSON: CreatureTrace } {
  if (!syntheticKeys || syntheticKeys.size === 0) {
    return { bestCreatureJSON, bestTraceJSON };
  }

  // Issue #1923: Remove synthetic synapses after training completes.
  remove(creature, syntheticKeys, plankConstant);
  // Invalidate caches after structural change.
  creature.clearState();

  // Update bestCreatureJSON to reflect the cleaned creature.
  const cleanedCreatureJSON = exportJSONWithRuntimeIds(creature);

  // Re-align the trace to the cleaned topology. Exact triple match first;
  // an untyped cleaned row also accepts a typed trace row on the same pair
  // so an IF→IDENTITY downgrade does not drop the only remaining outward
  // synapse (Issue #3873).
  const cleanedRolesByPair = new Map<string, Set<string>>();
  for (const s of cleanedCreatureJSON.synapses) {
    if (typeof s.fromUUID !== "string" || typeof s.toUUID !== "string") {
      continue;
    }
    const pair = `${s.fromUUID}->${s.toUUID}`;
    let roles = cleanedRolesByPair.get(pair);
    if (!roles) {
      roles = new Set<string>();
      cleanedRolesByPair.set(pair, roles);
    }
    roles.add(s.type ?? "");
  }
  const remainingNeuronUuids = new Set<string>();
  for (const n of cleanedCreatureJSON.neurons) {
    if (typeof n.uuid === "string") remainingNeuronUuids.add(n.uuid);
  }

  // Build a map of creature neuron properties for trace sync (keyed by wire uuid).
  const creatureNeuronProps = new Map<
    string,
    { squash?: string; bias: number; type: string }
  >();
  for (const n of cleanedCreatureJSON.neurons) {
    if (typeof n.uuid === "string") {
      creatureNeuronProps.set(n.uuid, {
        squash: n.squash,
        bias: n.bias,
        type: n.type,
      });
    }
  }

  const cleanedTraceJSON: CreatureTrace = {
    ...bestTraceJSON,
    synapses: syncTraceSynapseRoles(
      bestTraceJSON.synapses,
      cleanedRolesByPair,
    ),
    neurons: bestTraceJSON.neurons.filter((n) =>
      typeof n.uuid === "string" && remainingNeuronUuids.has(n.uuid)
    ).map((n) => {
      // Sync neuron properties (squash, bias, type) with the
      // cleaned creature. Training can change squash types
      // (e.g. IF → IDENTITY) which must be reflected in the trace.
      const uuid = n.uuid as string;
      const props = creatureNeuronProps.get(uuid);
      if (props) {
        return { ...n, squash: props.squash, bias: props.bias };
      }
      return n;
    }),
  };

  return {
    bestCreatureJSON: cleanedCreatureJSON,
    bestTraceJSON: cleanedTraceJSON,
  };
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
 * large creature any one of them can overrun the watchdog grace: none runs, and
 * there is no teardown restore. Untrained synthetic probes are disconnected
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
  const { bestTraceJSON } = pruneSyntheticSynapses(
    creature,
    loop.bestCreatureJSON,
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
 * Finalise training: load best creature, prune synthetic synapses,
 * compact, and package the final result.
 */
export function finaliseTraining(
  creature: Creature,
  loop: TrainingLoopResult,
  iterationConfig: BackPropagationArguments,
  iterations: number,
  feedbackLoop: boolean,
  syntheticKeys: Set<string> | undefined,
  ID: string,
): TrainingResult {
  let { bestCreatureJSON, bestTraceJSON } = loop;

  // Issue #3776: single-epoch runs are deliberately not restored — the best
  // snapshot is taken *before* the epoch's update, so reloading it would discard
  // the only epoch's learning entirely. Rollback needs a second epoch to
  // compare against, which is why scheduled training requests two.
  if (iterations > 1) {
    creature.loadFrom(bestCreatureJSON, false, "training:teardownRestore"); // If not called via the worker.
  }

  const pruned = pruneSyntheticSynapses(
    creature,
    bestCreatureJSON,
    bestTraceJSON,
    syntheticKeys,
    iterationConfig.plankConstant,
  );
  bestCreatureJSON = pruned.bestCreatureJSON;
  bestTraceJSON = pruned.bestTraceJSON;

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
    compact = stages.compactUnused(
      bestTraceJSON,
      iterationConfig.plankConstant,
    );
    // Issue #3970: `compactUnused` spends a grace round on the copy it returns.
    // The `compactVariants` fallback below does not, so record which lineage
    // produced `compact` and spend the round explicitly when it did not.
    compactWasAged = compact !== undefined;
    if (!compact) {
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
