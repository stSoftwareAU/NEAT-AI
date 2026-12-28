/**
 * Reads the cases under `test/fixtures/evolution/completed-results/` and hands
 * their finished work to `processCompletedResults` (Issue #4493).
 * `test/fixtures/evolution/completed-results/record.ts` writes the answers
 * down and `CompletedResultsReplay.ts` holds the TypeScript to them.
 */
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { DiscoveryAnalysisOutcome } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import type { DiscoveryCompleteEvent } from "@config/TrainingEvent.ts";
import { Creature } from "@creature";
import type { DiscoveryReplayDirResult } from "@discovery/DiscoveryReplayRunnerTypes.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { Genus } from "@neat/Genus.ts";
import { Neat } from "@neat/Neat.ts";
import { processCompletedResults } from "@neat/ProcessCompletedResults.ts";
import type { ResponseData } from "../../src/multithreading/workers/WorkerHandler.ts";

export interface CompletedResultsCase {
  name: string;
  notes: string;
  /** The champion of the generation the results are merged into. */
  fittest: CreatureExport;
  /** Every list is in the order the work finished. */
  training: {
    id: string;
    durationMs: number;
    /** `null` where training ended with an error that is not a number. */
    error: number | null;
    creature: CreatureExport;
    backtracked?: CreatureExport;
    forward?: CreatureExport;
    compact?: CreatureExport;
  }[];
  discovery: {
    id: string;
    durationMs: number;
    improvedCreature?: CreatureExport;
    analysisOutcome?: DiscoveryAnalysisOutcome;
    heapAbortedAtExtensionBoundary?: boolean;
  }[];
  replay: { key?: string; creature?: CreatureExport }[];
  expected: MergedResults | { refused: string };
}

export interface MergedResults {
  /** What joins the next population, in order. */
  creatures: CreatureExport[];
  /** Each merged training task and how long it took, in the order merged. */
  training: { id: string; durationMs: number }[];
  discoveryIDs: string[];
  replayKeys: string[];
  /** What listeners are told of each finished discovery. */
  discoveryEvents: Pick<DiscoveryCompleteEvent, "outcome" | "elapsedMs">[];
}

export const CASES = new URL(
  "../fixtures/evolution/completed-results/cases.json",
  import.meta.url,
);

export function readCompletedResults(): CompletedResultsCase[] {
  return JSON.parse(Deno.readTextFileSync(CASES)).cases;
}

export function mergeResults(
  given: CompletedResultsCase,
): CompletedResultsCase["expected"] {
  const { fittest, training, discovery, replay } = structuredClone(given);
  const champion = Creature.fromJSON(fittest);
  const discoveryEvents: MergedResults["discoveryEvents"] = [];
  const neat = new Neat(champion.input, champion.output, {
    onTrainingEvent(event) {
      if (event.kind === "discovery_complete") {
        const { outcome, elapsedMs } = event;
        discoveryEvents.push({ outcome, elapsedMs });
      }
    },
  }, []);
  neat.trainingComplete = training.map((t, taskID) => {
    const { id, durationMs, error, ...variants } = t;
    const train = {
      ID: id,
      error: error ?? NaN,
      trace: undefined,
      ...variants,
    };
    return { taskID, duration: durationMs, train } as unknown as ResponseData;
  });
  neat.discoveryComplete = discovery.map(({ id, durationMs, ...rest }, i) => {
    const discover = { ID: id, ...rest };
    return {
      taskID: i,
      duration: durationMs,
      discover,
    } as unknown as ResponseData;
  });
  neat.discoveryReplayQueue.getCompletedResults = () =>
    replay.map(({ key, creature }) => ({
      original: { error: 0.5, score: 0.5 },
      improvement: creature &&
        {
          key,
          creature,
          changeType: "x",
          error: 0.1,
          score: 0.9,
          scoreDelta: 0.4,
        },
      evaluatedSingles: 1,
      evaluatedCombos: 0,
    } as unknown as DiscoveryReplayDirResult));

  const merged = { discoveryIDs: [], replayKeys: [] };
  const trained = new Map<string, number | undefined>();
  try {
    const creatures = processCompletedResults(
      neat,
      champion,
      new Genus(),
      merged,
      trained,
    );
    return JSON.parse(JSON.stringify({
      creatures: creatures.map((c) => c.exportJSON()),
      training: [...trained].map(([id, durationMs]) => ({ id, durationMs })),
      ...merged,
      discoveryEvents,
    }));
  } catch (error) {
    if (error instanceof DiscoveryError) return { refused: error.reason };
    throw error;
  }
}
