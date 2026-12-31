/**
 * What every evolution needs on this side. The run itself is in Rust
 * (`neat-ai/src/evolve/`). What is left here is what only this process holds: the
 * caller's creature, the logger, the callback for events, and SIGTERM.
 */

import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  memoryUsage,
  usualDiscoveryFolder,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import { askedSettings, type NeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { TrainingEvent } from "@config/TrainingEvent.ts";
import { Creature } from "@creature";
import { captureHardwareDescriptors } from "@creature/EvolveHardwareDescriptors.ts";
import type { EpisodeTrialsEvent } from "@creature/EpisodeTrials.ts";
import { serialiseOptionsEcho } from "@creature/EvolveOptionsEcho.ts";
import type { EvolveResult } from "@creature/EvolveRunStatistics.ts";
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
  | { event: TrainingEvent | EpisodeTrialsNote };

type EpisodeTrialsNote = EpisodeTrialsEvent & {
  readonly kind: "episode_trials";
  readonly timestamp: string;
};

/** A creature that is to play episodes. */
export interface Candidate {
  uuid: string;
  creature: CreatureExport;
}

interface News {
  notes: Note[];
  generation?: number;
  /** The creature of each is on a line of its own. */
  candidates?: { uuid: string }[];
  /** Of the episodes that each candidate is to play. */
  seeds?: number[];
  outcome?: Outcome;
  failure?: Failure;
  score?: number | null;
}

/** What is different between one kind of evolution and another. */
export interface EvolveRun {
  /** The name of the method that was called. */
  label: string;
  /** When the run began, in milliseconds since 1970. */
  start: number;
  /** The folder with the training data, unless the creatures play episodes. */
  data?: string;
  /** Hears the number of the run once it goes. */
  onStart?: (run: number) => void;
  /** Hears each event after the callback in the options has. */
  onEvent?: (event: TrainingEvent) => void;
  /** Hears what each creature's episodes came to. */
  onEpisodeTrials?: (event: EpisodeTrialsEvent) => void;
  /** Has each creature play an episode for each seed. The run doesn't wait for it. */
  onCandidates?: (
    generation: number,
    candidates: Candidate[],
    seeds: number[],
  ) => void;
}

/**
 * Evolves `creature` to the end of the run, and leaves the best creature in it.
 *
 * A run that fails leaves the best creature of the generations that were complete.
 */
export async function evolveToTheEnd(
  creature: Creature,
  options: NeatOptions,
  config: NeatConfig,
  about: EvolveRun,
): Promise<EvolveResult> {
  // These are for what the caller does with the creature. The run has no WASM.
  setMaxCachedWasmCreatureActivations(config.wasmCache.maxCachedActivations);
  setWasmCompilationCacheSize(config.wasmCache.compilationCacheSize);
  const { run } = await callNeatAiOnEachAsync<{ run: number }>(
    "evolve.start",
    [creature, ...config.creatures.map((other) => Creature.fromJSON(other))]
      .map((member) => member.exportJSON()),
    {
      ...settings(options, config),
      data: about.data,
      episodes: about.onCandidates !== undefined,
      mutate: config.mutation.map(({ name }) => name),
      squashDraws: Activations.squashDraws() ?? undefined,
      dna: config.CRISPRs.map((dna) => toPlain(dna)),
      // The program that works with the GPU is beside it.
      library: findNeatAiLibrary(),
      colours: !Deno.noColor,
      start: about.start,
    },
  );

  about.onStart?.(run);
  const { news: { outcome, failure }, champion } = await follow(
    run,
    config,
    about,
  );
  if (champion) {
    creature.loadFrom(champion, config.debug, about.label);
    creature.score = champion.score;
    champion.dispose();
  }
  if (!outcome) throw failed(about.label, failure!);
  return {
    ...outcome,
    error: outcome.error ?? Infinity,
    score: outcome.score ?? -Infinity,
    populationSize: config.populationSize,
    requestedOptions: serialiseOptionsEcho(options),
    hardware: captureHardwareDescriptors(),
  };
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
  about: EvolveRun,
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
      for (const note of news.notes) tell(note, config, about);
      if (!news.outcome && !news.failure) {
        if (!news.candidates) continue;
        const candidates = news.candidates.map(({ uuid }) => ({
          uuid,
          creature: lines.next().value as CreatureExport,
        }));
        about.onCandidates?.(news.generation!, candidates, news.seeds!);
        continue;
      }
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

function tell(
  note: Note,
  { onTrainingEvent }: NeatConfig,
  { onEvent, onEpisodeTrials }: EvolveRun,
): void {
  if (!note.event) {
    getLogger()[note.level](note.text);
    return;
  }
  let { event } = note;
  if (event.kind === "episode_trials") {
    const { kind: _kind, timestamp: _timestamp, ...trials } = event;
    onEpisodeTrials?.(trials);
    return;
  }
  if (event.kind === "generation_complete") {
    // JSON has no word for these.
    event = {
      ...event,
      bestFitness: event.bestFitness ?? -Infinity,
      averageFitness: event.averageFitness ?? -Infinity,
    };
  }
  emitTrainingEvent(onTrainingEvent, event);
  onEvent?.(event);
}
