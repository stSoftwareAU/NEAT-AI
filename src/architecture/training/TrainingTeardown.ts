/**
 * TrainingTeardown.ts — Post-training teardown phase.
 *
 * Issue #2399: Extracted from Training.ts. Applies the best creature
 * snapshot back, prunes synthetic synapses, filters trace data to match
 * the pruned topology, drops traces for neurons/synapses that were not
 * actually tracked, and compacts the final creature.
 */

import { Creature } from "@creature";
import { WasmRequestError } from "@errors/WasmRequestError.ts";
import { getLogger } from "@utils/Logger.ts";
import { compactUnused } from "@compact/CompactUnused.ts";
import { ageNewbornGrace } from "@architecture/NewbornGrace.ts";
import { selectCompactVariant } from "@compact/CompactVariants.ts";
import { validateOrDiagnose } from "@utils/Diagnostics.ts";
import { removeSyntheticSynapses } from "@propagate/RemoveSyntheticSynapses.ts";
import { exportJSONWithRuntimeIds } from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import type {
  CreatureExport,
  CreatureTrace,
} from "@architecture/CreatureInterfaces.ts";
import type { SparseConfigLike } from "@propagate/sparse/SparseConfigLike.ts";
import type { SynapseTrace } from "@architecture/SynapseInterfaces.ts";
import type { BackPropagationArguments } from "@propagate/BackPropagation.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import type { TrainingLoopResult } from "@architecture/training/TrainingLoop.ts";

/**
 * Resolve canonical wire UUIDs to runtime ids for an export that
 * includes both (internal snapshot).
 */
export function wireToRuntimeIdFromExport(
  json: CreatureExport,
): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < json.input; i++) {
    map.set(`input-${i}`, i);
  }
  for (const n of json.neurons) {
    if (typeof n.uuid === "string" && n.id !== undefined) {
      map.set(n.uuid, n.id);
    }
  }
  return map;
}

/**
 * Re-align a pre-`applyLearnings` trace to the cleaned creature's synapse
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
): { bestCreatureJSON: CreatureExport; bestTraceJSON: CreatureTrace } {
  if (!syntheticKeys || syntheticKeys.size === 0) {
    return { bestCreatureJSON, bestTraceJSON };
  }

  // Issue #1923: Remove synthetic synapses after training completes.
  removeSyntheticSynapses(creature, syntheticKeys, plankConstant);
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
      // cleaned creature. applyLearnings can change squash types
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
 * Strip trace data from neurons/synapses that were not actually tracked
 * by the sparse configuration. Mutates the provided trace in place.
 */
export function stripUntrackedTraces(
  bestTraceJSON: CreatureTrace,
  bestCreatureJSON: CreatureExport,
  sparseConfig: SparseConfigLike,
): void {
  const wireToRuntimeId = wireToRuntimeIdFromExport(bestCreatureJSON);

  bestTraceJSON.neurons.forEach((n) => {
    const uuid = typeof n.uuid === "string" ? n.uuid : undefined;
    const runtimeId = uuid !== undefined
      ? wireToRuntimeId.get(uuid)
      : undefined;
    if (runtimeId === undefined || !sparseConfig.traceNeeded(runtimeId)) {
      delete (n as { trace?: unknown }).trace;
    }
  });

  bestTraceJSON.synapses.forEach((s) => {
    const toUuid = typeof s.toUUID === "string" ? s.toUUID : undefined;
    const runtimeId = toUuid !== undefined
      ? wireToRuntimeId.get(toUuid)
      : undefined;
    if (runtimeId === undefined || !sparseConfig.traceNeeded(runtimeId)) {
      delete (s as { trace?: unknown }).trace;
    }
  });
}

/**
 * Finalise training: load best creature, prune synthetic synapses,
 * strip unused traces, compact, and package the final result.
 *
 * `options.skipCompaction` returns the trained creature without the compacted
 * copy (Issue #4119: the finalisation budget is already spent). A function is
 * asked before each compaction stage, so a budget that runs out part-way
 * through stops the remaining, optional work instead of finishing it.
 */
export function finaliseTraining(
  creature: Creature,
  loop: TrainingLoopResult,
  iterationConfig: BackPropagationArguments,
  iterations: number,
  feedbackLoop: boolean,
  syntheticKeys: Set<string> | undefined,
  ID: string,
  options: { skipCompaction?: boolean | (() => boolean) } = {},
): TrainingResult {
  let { bestCreatureJSON, bestTraceJSON } = loop;

  // Issue #3776: single-epoch runs are deliberately not restored — the best
  // snapshot is taken *before* `applyLearnings`, so reloading it would discard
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

  if (loop.sparseConfig) {
    stripUntrackedTraces(bestTraceJSON, bestCreatureJSON, loop.sparseConfig);
  }

  // Issue #4119: a native run that is already past its deadline-plus-grace
  // window returns the trained weights without the optional compacted copy.
  const skipCompaction = options.skipCompaction;
  const compactionSkipped = (): boolean =>
    typeof skipCompaction === "function"
      ? skipCompaction()
      : skipCompaction === true;
  const withoutCompactedCopy = (): TrainingResult => {
    ageNewbornGrace(creature);
    ageNewbornGrace(bestTraceJSON);
    return {
      ID,
      iteration: loop.iteration,
      error: loop.bestError,
      trace: bestTraceJSON,
      compact: undefined,
    };
  };
  if (compactionSkipped()) return withoutCompactedCopy();

  let compact: Creature | undefined;
  let compactWasAged = false;
  try {
    compact = compactUnused(bestTraceJSON, iterationConfig.plankConstant);
    // Issue #3970: `compactUnused` spends a grace round on the copy it returns.
    // The `compactVariants` fallback below does not, so record which lineage
    // produced `compact` and spend the round explicitly when it did not.
    compactWasAged = compact !== undefined;
    if (!compact) {
      // Issue #4119: `compactUnused` can take long enough to spend the window;
      // the variant search that follows is the larger, optional cost.
      if (compactionSkipped()) return withoutCompactedCopy();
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
    return withoutCompactedCopy();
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
