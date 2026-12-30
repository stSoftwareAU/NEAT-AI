/**
 * Finds the neurons that do better with another squash, and combines what it
 * found. The work is done in Rust, in `neat-ai/src/design/`.
 *
 * @module
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { longCall } from "@discovery/LongCall.ts";
import { callNeatAiAboutAsync } from "@utils/NeatAiLibrary.ts";
import { alternativeSquashes } from "@intelligentDesign/AlternativeSquashes.ts";
import type { BestNeuronSquash } from "@intelligentDesign/BestNeuronSquash.ts";
import { scoringFields } from "@intelligentDesign/ScoringFields.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** An improvement as it crosses to and from Rust. */
interface Improvement extends Omit<BestNeuronSquash, "score"> {
  uuid: string;
  /** Text, because JSON has no infinity. */
  score: string;
}

/**
 * Options for squash improvement scanning.
 */
export interface ImproveSquashOptions {
  /** The creature export to improve */
  creature: CreatureExport;
  /** The target squash function to try substituting */
  targetSquash: string;
  /** Directory to write improved creatures to */
  outputDir: string;
  /** Directory containing scoring data */
  dataDir: string;
  /** The current best score of the creature */
  bestScore: number;
  /** NEAT options for scoring */
  options?: NeatOptions;
  /** Maximum number of improvements to find before stopping (default: 12) */
  maxImprovements?: number;
  /** Maximum neurons to try at a time, when that is less than `cpuCount` */
  maxPending?: number;
  /** Timeout in milliseconds (default: 60 minutes) */
  timeoutMs?: number;
  /** Epsilon for score comparison (default: 1e-8) */
  epsilon?: number;
  /**
   * Told how many neurons had their turn and how many there are. Several that
   * finish close together are reported once.
   */
  onProgress?: (completed: number, total: number) => void;

  /** What to try next on a neuron that does better with the target (default: `alternativeSquashes`) */
  alternativeSquashes?: readonly string[];

  /** How many neurons to try at a time (default: one per CPU core) */
  cpuCount?: number;
}

/**
 * Result from a squash improvement scan.
 */
export interface ImproveSquashResult {
  /** Map of neuron UUID to best squash info */
  improvements: Map<string, BestNeuronSquash>;
  /** Number of changed creatures that got a score */
  tested: number;
  /** Number of changed creatures that were scored or failed, alternatives included */
  attempted: number;
  /** Number of changed creatures that could not be scored */
  failed: number;
  /** Why, for the first 25 of those */
  errors: {
    /** The neuron that was changed */
    uuid: string;
    /** The squash that it got */
    squash: string;
    /** Whether that was the target or one of the alternatives */
    stage: "target" | "alternative";
    message: string;
  }[];
  /** Number of neurons that showed improvement */
  improved: number;
  /** Total time taken in milliseconds */
  duration: number;
  /** Whether the scan was terminated early due to timeout */
  timedOut: boolean;
}

/**
 * Tries `targetSquash` on every hidden neuron, in a random order, and writes each
 * creature that scores better to `outputDir`. Where the target helps, the
 * alternatives are tried on that neuron too, and the best stays.
 *
 * A file is there whole or not at all, and what is found stays when the time runs
 * out. A creature that cannot be scored is counted in `failed`.
 *
 * @throws DiscoveryError when a file cannot be written or there is no training
 *   data, and TopologyError when a squash does not exist.
 */
export async function scanForSquashImprovements(
  options: ImproveSquashOptions,
): Promise<ImproveSquashResult> {
  const { cpuCount = navigator.hardwareConcurrency || 4 } = options;
  const start = Date.now();
  const scan = (run: string) =>
    callNeatAiAboutAsync<
      & Pick<ImproveSquashResult, "tested" | "failed" | "errors" | "timedOut">
      & { improvements: Improvement[] }
    >("design.scan", options.creature, {
      run,
      ...scoringFields(options.dataDir, options.options),
      target: options.targetSquash,
      alternatives: options.alternativeSquashes ?? alternativeSquashes,
      folder: options.outputDir,
      bestScore: `${options.bestScore}`,
      epsilon: options.epsilon ?? 1e-8,
      // JSON has no word for Infinity, which is no limit.
      most: Math.min(options.maxImprovements ?? 12, Number.MAX_SAFE_INTEGER),
      threads: Math.min(cpuCount, options.maxPending ?? cpuCount),
      time: options.timeoutMs ?? 60 * 60 * 1000,
      seed: seedForElsewhere(),
    });
  const { answer: found } = await longCall(scan, {
    onProgress: options.onProgress,
  });
  const improvements = new Map(
    found.improvements.map(({ uuid, score, ...rest }) => [
      uuid,
      { ...rest, score: Number(score) },
    ]),
  );
  return {
    ...found,
    improvements,
    attempted: found.tested + found.failed,
    improved: improvements.size,
    duration: Date.now() - start,
  };
}

/**
 * Puts all improvements into one creature and scores it. When the best of them
 * alone does as well, that one is the answer.
 *
 * @param originalCreature - The creature that was scanned
 * @param improvements - What the scan found
 * @param dataDir - Directory containing scoring data
 * @param bestScore - The score of the original creature
 * @param options - NEAT options for scoring
 */
export async function combineImprovements(
  originalCreature: CreatureExport,
  improvements: Map<string, BestNeuronSquash>,
  dataDir: string,
  bestScore: number,
  options: NeatOptions = {},
): Promise<{ creature: CreatureExport; message: string }> {
  const combine = (run: string) =>
    callNeatAiAboutAsync<{ message: string }>(
      "design.combine",
      originalCreature,
      {
        run,
        ...scoringFields(dataDir, options),
        improvements: Array.from(
          improvements,
          ([uuid, improvement]): Improvement => ({
            ...improvement,
            uuid,
            score: `${improvement.score}`,
          }),
        ),
        bestScore: `${bestScore}`,
      },
    );
  const { answer: { message }, creatures } = await longCall(combine);
  return { creature: creatures.next().value ?? originalCreature, message };
}
