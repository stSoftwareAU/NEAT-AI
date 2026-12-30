/**
 * Supervised evolution. The whole run is in Rust (`neat-ai/src/evolve/`). What is
 * left here is what only this process holds: the caller's creature, the logger,
 * the callback for events, and SIGTERM.
 */

import { makeDataDir } from "@architecture/DataSet.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  memoryUsage,
  usualDiscoveryFolder,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import {
  askedSettings,
  createNeatConfig,
  type NeatConfig,
} from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { TrainingEvent } from "@config/TrainingEvent.ts";
import { Creature } from "@creature";
import { captureHardwareDescriptors } from "@creature/EvolveHardwareDescriptors.ts";
import { serialiseOptionsEcho } from "@creature/EvolveOptionsEcho.ts";
import type { EvolveResult } from "@creature/EvolveRunStatistics.ts";
import { assertEvolveCallerUsable } from "@creature/EvolveTeardown.ts";
import {
  RustTrainDirError,
  type RustTrainDirErrorReason,
} from "@errors/RustTrainDirError.ts";
import { Activations } from "@methods/activations/Activations.ts";
import { emitTrainingEvent } from "@neat/TrainingEventEmitter.ts";
import { getLogger, type Logger } from "@utils/Logger.ts";
import {
  callNeatAi,
  callNeatAiOnEachAsync,
  failed,
  type Failure,
  findNeatAiLibrary,
  sendAsync,
} from "@utils/NeatAiLibrary.ts";
import { toPlain } from "@utils/PlainJson.ts";
import { setWasmCompilationCacheSize } from "@wasm/WasmCompilationCache.ts";
import { setMaxCachedWasmCreatureActivations } from "@wasm/WasmCreatureActivationLRU.ts";

/** How long the library waits for something to tell before it is asked again. */
const WAIT_MS = 1000;

/** What a run came to, as JSON has it: `null` is a number that is not finite. */
type Outcome =
  & Omit<
    EvolveResult,
    "error" | "score" | "populationSize" | "requestedOptions" | "hardware"
  >
  & { error: number | null; score: number | null };

type Note =
  | { level: keyof Logger; text: string; event?: undefined }
  | { event: TrainingEvent };

interface News {
  notes: Note[];
  outcome?: Outcome;
  failure?: Failure;
  score?: number | null;
}

/** When a run began, for a test that starts one in the past. */
export interface EvolveDirDeps {
  startTimeMS?: number;
}

/**
 * Evolves `creature` on the training data in `dataSetDir`, and leaves the best
 * creature in it.
 *
 * A run that fails leaves the best creature of the generations that were complete.
 */
export async function evolveDir(
  creature: Creature,
  dataSetDir: string,
  options: NeatOptions,
  deps?: EvolveDirDeps,
): Promise<EvolveResult> {
  assertEvolveCallerUsable(creature, "evolveDir");
  const start = deps?.startTimeMS ?? Date.now();
  return evolve(
    creature,
    dataSetDir,
    options,
    createNeatConfig(options),
    start,
  );
}

/** Like {@link evolveDir}, on training data that is in memory. */
export async function evolveDataSet(
  creature: Creature,
  dataSet: DataRecordInterface[],
  options: NeatOptions,
): Promise<EvolveResult> {
  assertEvolveCallerUsable(creature, "evolveDataSet");
  const start = Date.now();
  const config = createNeatConfig(options);
  const dataSetDir = makeDataDir(dataSet, config.dataSetPartitionBreak, {
    input: creature.input,
    output: creature.output,
  });
  try {
    return await evolve(creature, dataSetDir, options, config, start);
  } finally {
    await Deno.remove(dataSetDir, { recursive: true });
  }
}

async function evolve(
  creature: Creature,
  dataSetDir: string,
  options: NeatOptions,
  config: NeatConfig,
  start: number,
): Promise<EvolveResult> {
  assertCanTrain(config);
  // These are for what the caller does with the creature. The run has no WASM.
  setMaxCachedWasmCreatureActivations(config.wasmCache.maxCachedActivations);
  setWasmCompilationCacheSize(config.wasmCache.compilationCacheSize);
  const { run } = await callNeatAiOnEachAsync<{ run: number }>(
    "evolve.start",
    [creature, ...config.creatures.map((other) => Creature.fromJSON(other))]
      .map((member) => member.exportJSON()),
    {
      ...settings(options, config),
      data: dataSetDir,
      mutate: config.mutation.map(({ name }) => name),
      squashDraws: Activations.squashDraws() ?? undefined,
      dna: config.CRISPRs.map((dna) => toPlain(dna)),
      // The program that works with the GPU is beside it.
      library: findNeatAiLibrary(),
      colours: !Deno.noColor,
      start,
    },
  );

  const { news: { outcome, failure }, champion } = await follow(run, config);
  if (champion) {
    creature.loadFrom(champion, config.debug, "evolveDir");
    creature.score = champion.score;
    champion.dispose();
  }
  if (!outcome) throw failed("evolveDir", failure!);
  return {
    ...outcome,
    error: outcome.error ?? Infinity,
    score: outcome.score ?? -Infinity,
    populationSize: config.populationSize,
    requestedOptions: serialiseOptionsEcho(options),
    hardware: captureHardwareDescriptors(),
  };
}

/** Refuses a run whose trainings would all be refused, before it does anything. */
function assertCanTrain({ trainPerGen, costName }: NeatConfig): void {
  const { refusal } = callNeatAi<
    { refusal: { reason: RustTrainDirErrorReason; message: string } | null }
  >("evolve.check", { trainPerGen, costName });
  if (refusal) {
    throw new RustTrainDirError(
      `evolveDir: ${refusal.message}`,
      refusal.reason,
    );
  }
}

/** The options as the caller wrote them, with what only this process knows. */
function settings(options: NeatOptions, config: NeatConfig) {
  const asked = askedSettings(options);
  asked.options.discoveryBaseDirectory = config.discoveryBaseDirectory ??
    usualDiscoveryFolder();
  // Rust cannot ask the caller's own random source, so that gives the seed.
  if (options.rng) {
    asked.options.seed = options.rng.randomInt(0, 0xFFFF_FFFF);
  }
  return asked;
}

/** Passes on what a run has to tell until it is over. */
async function follow(
  run: number,
  config: NeatConfig,
): Promise<{ news: News; champion?: Creature }> {
  const interrupt = () => {
    getLogger().info("SIGTERM received, saving progress...");
    callNeatAi("evolve.stop", { run });
  };
  Deno.addSignalListener("SIGTERM", interrupt);
  try {
    while (true) {
      const request = { call: "evolve.next", run, waitMs: WAIT_MS };
      // One look after the other is the point.
      // deno-lint-ignore no-await-in-loop
      const lines = await sendAsync("evolve.next", [
        { ...request, usage: memoryUsage() },
      ]);
      const news = lines.next().value as News;
      for (const note of news.notes) tell(note, config);
      if (!news.outcome && !news.failure) continue;
      const best = lines.next().value as CreatureExport | undefined;
      if (!best) return { news };
      const champion = Creature.fromJSON(best);
      champion.score = news.score ?? -Infinity;
      return { news, champion };
    }
  } finally {
    Deno.removeSignalListener("SIGTERM", interrupt);
  }
}

function tell(note: Note, { onTrainingEvent }: NeatConfig): void {
  if (!note.event) {
    getLogger()[note.level](note.text);
    return;
  }
  let { event } = note;
  if (event.kind === "generation_complete") {
    // JSON has no word for these.
    event = {
      ...event,
      bestFitness: event.bestFitness ?? -Infinity,
      averageFitness: event.averageFitness ?? -Infinity,
    };
  }
  emitTrainingEvent(onTrainingEvent, event);
}
