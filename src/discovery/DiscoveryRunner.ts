/**
 * Improves one creature with discovery: `Creature.discoveryDir()`.
 *
 * All of it runs in the Rust library: the search, the candidates made of what it
 * found, their scores, and the caches of what helped and what did not. See
 * `neat-ai/src/discovery/cycle/`. This file has the checks on the options and
 * passes them on.
 *
 * @module DiscoveryRunner
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { callDiscovery } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { isRustDiscoveryEnabled } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import { createNeatConfig, type NeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { Creature } from "@creature";
import type {
  DiscoveredNeuronDetails,
  DiscoveryChangeType,
} from "@discovery/DiscoveryCandidates.ts";
import { preFlightDiskSpaceCheck } from "@discovery/DiskSpaceMonitor.ts";
import { subnetworkIndex } from "@discovery/SubnetworkHashIndex.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { INSTALL_NEAT_AI } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

const DAY = 24 * 60 * 60 * 1000;

/** What `discoverDir()` needs. */
export interface DiscoveryDirInput {
  creature: Creature;
  dataDir: string;
  options: NeatOptions;
}

/** A change that made the creature better. */
export interface DiscoveryImprovement {
  changeType: string;
  error: number;
  score: number;
  scoreDelta: number;
  message: string;
  creature: CreatureExport;
}

/** How one creature did. */
export interface DiscoveryEvaluationSummary {
  kind: "original" | "candidate";
  changeType?: DiscoveryChangeType;
  description?: string;
  score: number;
  error: number;
  scoreDelta?: number;
  improved: boolean;
  archivePath?: string;
  errorDelta?: number;
  errorDeltaPct?: number;
  /** Details of discovered neuron (for single neuron candidates). */
  neuronDetails?: DiscoveredNeuronDetails;
}

/** What came of it. */
export interface DiscoveryDirResult {
  discovery: DiscoverResult;
  original: {
    error: number;
    score: number;
  };
  /** The single best improvement (highest score). */
  improvement?: DiscoveryImprovement;
  /**
   * Issue #1732: Additional successful discoveries beyond the primary
   * improvement, sorted by score descending.  Only populated when two
   * or more candidates beat the original.
   */
  additionalImprovements?: DiscoveryImprovement[];
  evaluations?: DiscoveryEvaluationSummary[];
  candidateArchiveDir?: string;
  reScoringTime?: number; // Time spent re-scoring candidates (ms)
}

/** What `Creature.discoveryDir()` needs of a runner. A test can bring its own. */
export interface DiscoveryRunnerLike {
  discoverDir(input: DiscoveryDirInput): Promise<DiscoveryDirResult>;
}

/** Runs discovery in the Rust library. */
export class DiscoveryRunner implements DiscoveryRunnerLike {
  async discoverDir(input: DiscoveryDirInput): Promise<DiscoveryDirResult> {
    // This is about the library only. Without a GPU the search finds nothing
    // and its outcome says so (Issue #3692).
    if (!isRustDiscoveryEnabled()) {
      throw new DiscoveryError(
        `Discovery requires NEAT-AI's Rust library. ${INSTALL_NEAT_AI}`,
        "LIBRARY_NOT_FOUND",
      );
    }

    const { creature, dataDir, options } = input;
    const config = createNeatConfig(options);
    checkConfig(config);
    const { answer: { discovery, outcome }, creatures } = await callDiscovery<{
      discovery: DiscoverResult;
      outcome: Omit<DiscoveryDirResult, "discovery">;
    }>(
      "discovery.run",
      creature,
      dataDir,
      config,
      { cycle: cycleFields(config) },
    );
    const { improvement, additionalImprovements = [] } = outcome;
    for (const each of [improvement ?? [], additionalImprovements].flat()) {
      each.creature = creatures.next().value;
    }
    return { discovery, ...outcome };
  }
}

function checkConfig(config: NeatConfig): void {
  if (config.discoverySampleRate <= 0) {
    throw new ConfigurationError(
      "Discovery requires a positive discoverySampleRate.",
      "OUT_OF_RANGE",
    );
  }
  if (config.discoveryRecordTimeOutMinutes <= 0) {
    throw new ConfigurationError(
      "Discovery requires a positive discoveryRecordTimeOutMinutes setting.",
      "OUT_OF_RANGE",
    );
  }

  // Issue #1703: Pre-flight disk space check before starting discovery
  const disk = config.discoveryDiskSpace;
  if (
    disk.enabled &&
    !preFlightDiskSpaceCheck(
      config.discoveryBaseDirectory ?? ".discovery",
      disk.minFreeDiskMB,
      disk.criticalFreeDiskMB,
    )
  ) {
    throw new DiscoveryError(
      "Discovery aborted due to critically low disk space. " +
        `Free disk space is below ${disk.criticalFreeDiskMB} MB threshold. ` +
        "Free up disk space or adjust discoveryDiskSpace.criticalFreeDiskMB.",
      "DISK_SPACE_CRITICAL",
    );
  }
}

/** How to go on from what the search found. */
function cycleFields(config: NeatConfig) {
  const limits = config.discoveryCache;
  return {
    threads: config.threads,
    feedbackLoop: config.feedbackLoop,
    outputWeights: config.outputWeights,
    minimums: config.discoveryMinCandidatesPerCategory,
    successCache: config.discoverySuccessCacheDir || undefined,
    failureCache: config.discoveryFailureCacheDir || undefined,
    retryFailures: config.discoveryFailureCacheBypassOnDrought,
    cacheLimits: {
      successes: limits.successMaxEntries,
      failures: limits.failureMaxEntries,
      ttlMs: limits.ttlDays * DAY,
      archiveTtlMs: limits.obsoleteTTLDays * DAY,
    },
    ...subnetworkIndex(),
    archive: ".discovery/candidates",
    summarise: !config.discoveryDisableEvaluationSummaryLogging,
    colours: !Deno.noColor,
    trace: Deno.env.get("NEAT_AI_TRACE_PREDICTION") === "1",
    verbose: config.verbose,
    seed: seedForElsewhere(),
  };
}
