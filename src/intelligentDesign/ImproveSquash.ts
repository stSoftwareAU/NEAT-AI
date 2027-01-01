/**
 * Finds the neurons that do better with another squash, and combines what it
 * found. The work is done in Rust, in `neat-ai/src/design/`.
 *
 * @module
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import {
  rustScorerFolder,
  rustScorerVariables,
} from "@config/RustScorerConfig.ts";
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
 * What scores the changed creatures: the Rust library, each on a thread of its own, or
 * the `rust_scorer` program, many in a call. `rustScorer` in the NEAT options and its
 * environment variables say where the program is and how long a call may take.
 */
export type SquashScorer = "library" | "program";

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
  /**
   * Maximum number of improvements to find before stopping (default: 12). With
   * `scorer: "program"` every neuron gets its turn, and the best so many stay.
   */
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

  /** Whether to try the output neurons too, and not only the hidden ones (default: false) */
  includeOutputs?: boolean;

  /**
   * After so many milliseconds, no other neuron gets its turn once there is an
   * improvement (default: every neuron gets its turn)
   */
  enoughAfterMs?: number;

  /**
   * What scores the changed creatures (default: "library"). With a lot of training
   * data the "program" reads it less often. `cpuCount` and `maxPending` then count for
   * nothing.
   */
  scorer?: SquashScorer;

  /** How many creatures the program gets in a call at most (default: 64) */
  batchSize?: number;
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
  /** Whether it ended early because of `enoughAfterMs` */
  hadEnough: boolean;
  /**
   * Number of changed creatures in a call of the program that took longer than it may.
   * They are not in `attempted`.
   */
  unscored: number;
  /** The calls of the program */
  scorerCalls: {
    /** How many there were */
    made: number;
    /** The time they took together in milliseconds */
    ms: number;
    /** In how many of them it worked out only once what the creatures have in common */
    hosted: number;
    /** Why it did not in others, and in how many */
    fallbacks: { reason: string; calls: number }[];
  };
}

/** What the Rust library needs to have the program score. */
function programFields(options: NeatOptions = {}) {
  return {
    // `strict` was once one of the settings, and saying no to it is refused.
    rustScorer: { ...options.rustScorer, strict: undefined },
    env: rustScorerVariables(),
    temporary: rustScorerFolder(),
  };
}

/**
 * Tries `targetSquash` on every hidden neuron, in a random order, and writes each
 * creature that scores better to `outputDir`. Where the target helps, the
 * alternatives are tried on that neuron too, and the best stays.
 *
 * A file is there whole or not at all, and what is found stays when the time runs
 * out. A creature that cannot be scored is counted in `failed`.
 *
 * With `scorer: "program"` no call starts that would not end in time, by the slowest so
 * far, and a call that takes longer than it may ends the scan.
 *
 * @throws DiscoveryError when a file cannot be written or there is no training
 *   data, TopologyError when a squash does not exist, and ScorerStrictError when the
 *   program fails.
 */
export async function scanForSquashImprovements(
  options: ImproveSquashOptions,
): Promise<ImproveSquashResult> {
  const { cpuCount = navigator.hardwareConcurrency || 4 } = options;
  const start = Date.now();
  const scan = (run: string) =>
    callNeatAiAboutAsync<
      & Omit<
        ImproveSquashResult,
        "improvements" | "attempted" | "improved" | "duration"
      >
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
      outputs: options.includeOutputs,
      enoughAfter: options.enoughAfterMs,
      ...(options.scorer === "program"
        ? { ...programFields(options.options), batch: options.batchSize ?? 64 }
        : {}),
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
 * @param scorer - What scores the combined creature
 */
export async function combineImprovements(
  originalCreature: CreatureExport,
  improvements: Map<string, BestNeuronSquash>,
  dataDir: string,
  bestScore: number,
  options: NeatOptions = {},
  scorer: SquashScorer = "library",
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
        ...(scorer === "program" ? programFields(options) : {}),
      },
    );
  const { answer: { message }, creatures } = await longCall(combine);
  return { creature: creatures.next().value ?? originalCreature, message };
}
