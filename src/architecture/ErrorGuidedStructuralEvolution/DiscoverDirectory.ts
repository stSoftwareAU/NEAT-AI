import type { Creature } from "@creature";
import type { NeatConfig } from "@config/NeatConfig.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import type { DiscoverResult } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverResult.ts";
import { discoveryGpuRefusalReason } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryGpuPolicy.ts";
import {
  discoveryNativeLifecycleId,
  discoveryTeardownReason,
  enterDiscoveryNativeCall,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { focusNeuronUuids } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";
import {
  closeRustLibrary,
  isRustDiscoveryEnabled,
  isRustGpuAvailable,
  openWorkerDiscoveryGpuLifecycle,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { cleanOrphanedDiscoveryDirs } from "@discovery/DiscoveryCleanup.ts";
import {
  defaultMemoryUsageProvider,
  resolveHeapLimit,
} from "@neat/MemoryMonitor.ts";
import { getLogger } from "@utils/Logger.ts";
import {
  callNeatAi,
  callNeatAiAboutAsync,
  INSTALL_NEAT_AI,
} from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** How often to pass on what a search logs, in milliseconds. */
const LOOK_EVERY = 250;

const MINUTE = 60_000;

/** The longest that recording or analysing may take. */
const LONGEST = 60 * MINUTE;

interface Look {
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
  /** Whether a step that the search gave up still runs after its answer. */
  running?: boolean;
}

/**
 * Searches for structural improvements of one creature: records what it does
 * with the training data in `dataDir`, analyses that, and says what might help.
 */
export async function recordDirectory(
  creature: Creature,
  dataDir: string,
  config: NeatConfig,
): Promise<DiscoverResult> {
  const ID = CreatureUtil.makeUUID(creature);
  if (!isRustDiscoveryEnabled()) {
    if (config.verbose || config.log > 0) {
      const teardown = discoveryTeardownReason();
      getLogger().warn(
        `🔧 Discovery skipped: ${
          teardown === undefined
            ? `Rust discovery library not available. ${INSTALL_NEAT_AI}`
            : `${teardown}.`
        }`,
      );
    }
    return { ID, analysisOutcome: "skipped-discovery-unavailable" };
  }
  const { answer } = await callDiscovery<Omit<DiscoverResult, "ID">>(
    "discovery.discover",
    creature,
    dataDir,
    config,
  );
  return { ID, ...answer };
}

/**
 * Makes a `call` that searches for improvements of `creature`, with the training
 * data in `dataDir`. `fields` are what that call needs besides.
 *
 * The Rust library does all of the work. Here is what only this side knows: the
 * options, the memory that Deno holds, whether the worker is about to end, and
 * where the log goes. The creatures of the answer come apart from it.
 */
export async function callDiscovery<Answer>(
  call: "discovery.discover" | "discovery.run",
  creature: Creature,
  dataDir: string,
  config: NeatConfig,
  fields: Record<string, unknown> = {},
): Promise<{ answer: Answer; creatures: Iterator<CreatureExport> }> {
  const folder = config.discoveryBaseDirectory ?? defaultFolder();
  cleanOrphanedDiscoveryDirs(folder);
  const run = crypto.randomUUID();
  const look = (end = false) => {
    const { lines, running } = callNeatAi<Look>("discovery.look", {
      run,
      usage: memoryUsage(),
      stop: discoveryTeardownReason(),
      end,
    });
    for (const { level, text } of lines) getLogger()[level](text);
    return running === true;
  };
  const gpu = await openGpu();
  // The end of the worker waits for steps that the search gave up, too. When
  // that end has begun, the search is refused.
  const leave = enterDiscoveryNativeCall() ?? (() => {});
  const looks = setInterval(look, LOOK_EVERY);
  try {
    return await callNeatAiAboutAsync<Answer>(call, exportJSON(creature), {
      run,
      id: CreatureUtil.makeUUID(creature),
      data: dataDir,
      folder,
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
      gpuLifecycle: gpu.lifecycle,
      gpuReason: gpu.reason,
      verbose: config.verbose || config.log > 0,
      seed: seedForElsewhere(),
      ...fields,
    });
  } finally {
    clearInterval(looks);
    try {
      lookUntilOver(() => look(true), leave);
    } finally {
      await gpu.close();
      // The next search looks for the library and the GPU again.
      closeRustLibrary();
    }
  }
}

/** Looks after what still runs once a search has answered, and then `leave`s. */
export function lookUntilOver(look: () => boolean, leave: () => void): void {
  let running = false;
  try {
    running = look();
  } finally {
    if (running) {
      Deno.unrefTimer(
        setTimeout(() => lookUntilOver(look, leave), LOOK_EVERY),
      );
    } else {
      leave();
    }
  }
}

/** Where searches make their folders, unless the options say. */
function defaultFolder(): string {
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
function memoryUsage() {
  const usage = defaultMemoryUsageProvider();
  return {
    heapUsed: usage.heapUsed,
    heapTotal: usage.heapTotal,
    heapLimit: resolveHeapLimit(usage),
    rss: usage.rss ?? 0,
    external: usage.external ?? 0,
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

/** The GPU for one search. Without a `lifecycle`, `reason` says why. */
interface Gpu {
  readonly lifecycle?: number;
  readonly reason?: string;
  close(): Promise<void>;
}

/**
 * Finds the process that has the GPU. A worker is given one. Anyone else starts
 * one, which ends with the search.
 */
async function openGpu(): Promise<Gpu> {
  const close = () => Promise.resolve();
  const refused = discoveryGpuRefusalReason();
  if (refused !== undefined) return { reason: refused, close };
  if (!(await isRustGpuAvailable())) {
    return { reason: "GPU adapter not available", close };
  }
  const given = discoveryNativeLifecycleId();
  if (given !== undefined) return { lifecycle: given, close };
  const own = openWorkerDiscoveryGpuLifecycle();
  if (own === undefined) return { reason: "GPU process unavailable", close };
  return {
    lifecycle: own.id,
    close: async () => own.release(await own.closeAdmission(0)),
  };
}
