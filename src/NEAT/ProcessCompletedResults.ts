/**
 * ProcessCompletedResults.ts - Drain completed training, discovery, and replay
 * results into a population of new/updated creatures.
 *
 * Extracted from `NeatEvolution.ts` (Issue #2395) so the main evolution loop
 * stays focused on orchestration. Behaviour is unchanged.
 */

import { assert } from "@std/assert";
import { blue } from "@std/fmt/colors";
import { addTag, getTag, removeTag } from "@stsoftware/tags/mod";

import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { validateAfterDiscoveryOrThrow } from "@discovery/DiscoveryPostValidate.ts";
import { chooseDiscoveryCompleteOutcome } from "@neat/DiscoveryOutcome.ts";
import type { Genus } from "@neat/Genus.ts";
import type { Approach } from "@neat/LogApproach.ts";
import type { Neat } from "@neat/Neat.ts";
import { logReplaySummary } from "@neat/NeatScheduling.ts";
import { emitTrainingEvent } from "@neat/TrainingEventEmitter.ts";
import { getLogger } from "@utils/Logger.ts";
import { clearForGc } from "@utils/ReleasableRef.ts";

/**
 * Identities of the discovery and replay creatures merged into the population
 * by `processCompletedResults` (Issue #4115). Lets an abandoned generation name
 * the creatures it discards.
 */
export interface MergedExternalResults {
  discoveryIDs: string[];
  replayKeys: string[];
}

/**
 * Process completed training, discovery, and replay results.
 * Returns an array of creatures to add to the population.
 *
 * Issue #4115: each discovery and replay creature actually merged is also
 * recorded in `merged` (by discovery ID and replay key), so a later
 * hard-deadline abandon can log what it discarded.
 * Issue #4107: the ID and duration of every training result merged here are
 * recorded in `mergedTrainIDs`. A creature's `trainID` tag cannot stand in for
 * this: discovery and replay creatures built from a trained fittest inherit
 * its tag. Issue #4099: the `Training <id> completed` line is not logged here
 * but by `Neat.commitMergedTraining()` when the generation commits, so a task
 * whose generation is abandoned logs only its `discarded` line.
 */
export function processCompletedResults(
  neat: Neat,
  fittest: Creature,
  _genus: Genus,
  merged: MergedExternalResults,
  mergedTrainIDs: Map<string, number | undefined>,
): Creature[] {
  const trainedPopulation: Creature[] = [];

  for (let i = neat.trainingComplete.length; i--;) {
    const r = neat.trainingComplete[i];
    assert(r.train, "No train found");
    if (!Number.isFinite(r.train.error)) {
      continue;
    }

    const json = r.train.creature;
    // Issue #4099: the terminal `completed` line is logged at commit by
    // `Neat.commitMergedTraining()`, whatever `verbose` says.
    mergedTrainIDs.set(r.train.ID, r.duration);

    // Issue #1913: Preserve PC approach tag from trace if present.
    const traceJSON = r.train.trace ? r.train.trace : null;
    const pcApproach = traceJSON ? getTag(traceJSON, "approach") : null;
    const isPC = pcApproach === "predictive-coding";

    addTag(
      json,
      "approach",
      (isPC ? "predictive-coding" : "trained") as Approach,
    );
    if (isPC && traceJSON) {
      const pcEnergy = getTag(traceJSON, "pc-energy");
      const pcSteps = getTag(traceJSON, "pc-inference-steps");
      const pcChanged = getTag(traceJSON, "pc-changed");
      if (pcEnergy) addTag(json, "pc-energy", pcEnergy);
      if (pcSteps) addTag(json, "pc-inference-steps", pcSteps);
      if (pcChanged) addTag(json, "pc-changed", pcChanged);
    }
    delete json.memetic;
    removeTag(json, "approach-logged");
    addTag(json, "trainID", r.train.ID);
    addTag(json, "trained", "YES");

    trainedPopulation.push(Creature.fromJSON(json, neat.config.debug));
    if (r.train.backtracked) {
      trainedPopulation.push(
        Creature.fromJSON(r.train.backtracked, neat.config.debug),
      );
    }
    if (r.train.forward) {
      trainedPopulation.push(
        Creature.fromJSON(r.train.forward, neat.config.debug),
      );
    }
    const compactJSON = r.train.compact ?? undefined;

    if (compactJSON) {
      if (neat.config.verbose) {
        getLogger().info(
          `Training ${blue(r.train.ID)} compacted`,
        );
      }

      // Issue #1913: Preserve PC approach on compact variant too.
      addTag(
        compactJSON,
        "approach",
        (isPC ? "predictive-coding-compact" : "compact") as Approach,
      );
      if (isPC && traceJSON) {
        const pcEnergy = getTag(traceJSON, "pc-energy");
        const pcSteps = getTag(traceJSON, "pc-inference-steps");
        const pcChanged = getTag(traceJSON, "pc-changed");
        if (pcEnergy) addTag(compactJSON, "pc-energy", pcEnergy);
        if (pcSteps) addTag(compactJSON, "pc-inference-steps", pcSteps);
        if (pcChanged) addTag(compactJSON, "pc-changed", pcChanged);
      }
      delete compactJSON.memetic;
      removeTag(compactJSON, "approach-logged");
      addTag(compactJSON, "trainID", r.train.ID);
      addTag(compactJSON, "trained", "YES");

      trainedPopulation.push(
        Creature.fromJSON(compactJSON, neat.config.debug),
      );
    }

    // Immediately clear large objects to help GC
    clearForGc(r.train, "creature");
    clearForGc(r.train, "trace");
    clearForGc(r.train, "compact");
    clearForGc(r.train, "backtracked");
    clearForGc(r.train, "forward");
  }
  neat.trainingComplete.length = 0;

  // Issue #1020: Process discovery results
  for (let i = neat.discoveryComplete.length; i--;) {
    const r = neat.discoveryComplete[i];
    assert(r.discover, "No discovery found");

    // Issue #1615: Emit discovery_complete event.
    // Issue #2737: Outcome selection is delegated to
    // `chooseDiscoveryCompleteOutcome` so the memory-pressure skip path
    // (`"heap_critical_skip"`) is picked over the silent
    // `"no_change"` fallback when `DataRecorder.recordFiles()` aborted at
    // the analysis-extension boundary.
    // Issue #4245: a skipped or cut-short analysis (`analysisOutcome` not
    // `"completed"`) with no improvement is reported as
    // `"analysis_incomplete"`.
    const outcome = chooseDiscoveryCompleteOutcome(r.discover);
    emitTrainingEvent(neat.config.onTrainingEvent, {
      kind: "discovery_complete",
      timestamp: Temporal.Now.instant().toString(),
      outcome,
      candidateCount: (r.discover.addHelpfulSynapses?.length ?? 0) +
        (r.discover.removeHarmfulSynapse ? 1 : 0) +
        (r.discover.candidateSquashes?.length ?? 0),
      elapsedMs: r.duration ?? 0,
    });

    if (r.discover.improvedCreature) {
      const discoveredCreature = Creature.fromJSON(
        r.discover.improvedCreature,
      );
      CreatureUtil.makeUUID(discoveredCreature);

      validateAfterDiscoveryOrThrow({
        baseCreature: fittest,
        discoveredCreature: discoveredCreature,
        discoveryID: r.discover.ID,
        operation: "discovered-creature-addition",
        feedbackLoop: neat.config.feedbackLoop,
      });

      trainedPopulation.push(discoveredCreature);
      merged.discoveryIDs.push(r.discover.ID);

      if (neat.config.verbose) {
        getLogger().info(
          `[Neat] Added discovered creature ${
            blue(discoveredCreature.uuid?.substring(0, 8) ?? "unknown")
          } to population (from discovery ${
            blue(
              r.discover.ID.substring(Math.max(0, r.discover.ID.length - 8)),
            )
          })`,
        );
      }
    }

    clearForGc(r.discover, "addHelpfulSynapses");
    clearForGc(r.discover, "removeHarmfulSynapse");
    clearForGc(r.discover, "candidateSquashes");
    clearForGc(r.discover, "improvedCreature");
  }
  neat.discoveryComplete.length = 0;

  // Issue #997: Process completed background replay results
  const replayResults = neat.discoveryReplayQueue.getCompletedResults();
  for (const result of replayResults) {
    logReplaySummary(neat.config, result);

    if (result.improvement?.creature) {
      const replayedCreature = Creature.fromJSON(
        result.improvement.creature as Parameters<
          typeof Creature.fromJSON
        >[0],
      );
      CreatureUtil.makeUUID(replayedCreature);

      addTag(replayedCreature, "approach", "discovery-replay");

      validateAfterDiscoveryOrThrow({
        baseCreature: fittest,
        discoveredCreature: replayedCreature,
        discoveryID: result.improvement.key ?? "replay",
        operation: "discovery-replay-addition",
        feedbackLoop: neat.config.feedbackLoop,
      });

      trainedPopulation.push(replayedCreature);
      merged.replayKeys.push(result.improvement.key ?? "replay");

      if (neat.config.verbose) {
        getLogger().info(
          `[Neat] Added replayed creature ${
            blue(replayedCreature.uuid?.substring(0, 8) ?? "unknown")
          } to population (score improvement: ${
            result.improvement.scoreDelta?.toFixed(4) ?? "N/A"
          })`,
        );
      }
    }
  }
  neat.discoveryReplayQueue.clearCompletedResults();

  return trainedPopulation;
}
