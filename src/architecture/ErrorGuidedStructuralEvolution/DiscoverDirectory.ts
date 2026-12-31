import type { Creature } from "@creature";
import type { NeatConfig } from "@config/NeatConfig.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { focusNeuronUuids } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { longCall, type LongCallNews } from "@discovery/LongCall.ts";
import { readHeapSizeLimit } from "@neat/HeapSizeLimit.ts";
import {
  callNeatAiAboutAsync,
  findNeatAiLibrary,
  type Sender,
} from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

const MINUTE = 60_000;

/** The longest that recording or analysing may take. */
const LONGEST = 60 * MINUTE;

/** What a search is made on, and what it is told while it goes on. */
export interface SearchBy extends Pick<LongCallNews, "enter" | "stop"> {
  /** Makes the call of the library, when that is a pool of threads. */
  sendBy?: Sender;
}

/**
 * Searches for structural improvements of one creature: records what it does
 * with the training data in `dataDir`, analyses that, and says what might help.
 */
export async function recordDirectory(
  creature: Creature,
  dataDir: string,
  config: NeatConfig,
  by: SearchBy = {},
): Promise<DiscoverResult> {
  const ID = CreatureUtil.makeUUID(creature);
  const { answer } = await callDiscovery<Omit<DiscoverResult, "ID">>(
    "discovery.discover",
    creature,
    dataDir,
    config,
    {},
    by,
  );
  return { ID, ...answer };
}

/**
 * Makes a `call` that searches for improvements of `creature`, with the training
 * data in `dataDir`. `fields` are what that call needs besides.
 *
 * The Rust library does all of the work. Here is what only this side knows: the
 * options, where the library is, the memory that Deno holds, whether the worker is
 * about to end, and where the log goes. The creatures of the answer come apart from it.
 */
export function callDiscovery<Answer>(
  call: "discovery.discover" | "discovery.run",
  creature: Creature,
  dataDir: string,
  config: NeatConfig,
  fields: Record<string, unknown> = {},
  { sendBy, ...news }: SearchBy = {},
): Promise<{ answer: Answer; creatures: Iterator<CreatureExport> }> {
  return longCall(
    (run) =>
      callNeatAiAboutAsync<Answer>(call, exportJSON(creature), {
        run,
        id: CreatureUtil.makeUUID(creature),
        data: dataDir,
        folder: config.discoveryBaseDirectory ?? usualDiscoveryFolder(),
        keepFiles: config.discoveryDisableCleanup,
        reuseRecording: config.discoverySkipRecordPhase,
        sampleRate: config.discoverySampleRate,
        batchSize: config.discoveryBatchSize,
        recordsPerChunk: Math.max(1, config.discoveryRustFlushRecords),
        bytesPerChunk: Math.max(1, config.discoveryRustFlushBytes),
        minimumCoverage: config.discoveryMinRecordCoverage,
        recordingTime: Math.min(
          LONGEST,
          config.discoveryRecordTimeOutMinutes * MINUTE,
        ),
        analysisTime: Math.min(
          LONGEST,
          config.discoveryAnalysisTimeoutMinutes * MINUTE,
        ),
        hardDeadline: config.discoveryHardDeadlineTS,
        neurons: config.discoveryMaxNeurons,
        neuronsAtATime: config.discoveryAnalysisChunkSize,
        timePerAnalysis: config.discoveryAnalysisPerChunkMaxMs,
        neuronsFirst: focusNeuronUuids(
          creature,
          config.discoveryFocusNeuronUUIDs,
        ),
        costOfGrowth: config.costOfGrowth,
        costName: config.costName,
        memory: config.memory,
        usage: memoryUsage(),
        // The program that works with the GPU is beside it.
        library: findNeatAiLibrary(),
        verbose: config.verbose || config.log > 0,
        seed: seedForElsewhere(),
        ...fields,
      }, sendBy),
    { ...news, usage: memoryUsage },
  );
}

/** Where searches make their folders, unless the options say. */
export function usualDiscoveryFolder(): string {
  const isOn = (name: string) => {
    try {
      const value = Deno.env.get(name)?.trim().toLowerCase();
      return value === "1" || value === "true";
    } catch {
      return false;
    }
  };
  // Tests run side by side, and some of them use the same creature.
  return isOn("DENO_TEST") || isOn("NEAT_AI_DISCOVERY_DETERMINISTIC")
    ? `.discovery/test-${Deno.pid}-${crypto.randomUUID().slice(0, 8)}`
    : ".discovery";
}

/** What this process holds, in bytes. 0 is for what nobody knows. */
export function memoryUsage() {
  const { heapUsed, heapTotal, rss, external } = Deno.memoryUsage();
  return {
    heapUsed,
    heapTotal,
    // The heap that is there now is only a small part of what it may become.
    heapLimit: readHeapSizeLimit() || heapTotal,
    rss,
    external,
    machine: machineMemory(),
  };
}

function machineMemory(): number {
  try {
    return Deno.systemMemoryInfo().total;
  } catch {
    return 0;
  }
}
