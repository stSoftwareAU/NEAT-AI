import { blue, yellow } from "@std/fmt/colors";
import { format } from "@std/fmt/duration";
import type { NeatConfig } from "@config/NeatConfig.ts";
import type { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { DiscoveryPerformanceStats } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import { shouldLogDiscovery } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryPerformance.ts";
import type { PhaseDiagnostics } from "@architecture/ErrorGuidedStructuralEvolution/PhaseDiagnostics.ts";
import type { RecordedData } from "@architecture/ErrorGuidedStructuralEvolution/Recording.ts";
import { getLogger } from "@utils/Logger.ts";

/** What the recording phase of a discovery works with. */
export interface RecordingContext {
  readonly ID: string;
  readonly config: NeatConfig;
  readonly discoverStructure: DiscoverStructure;
  /** The files with the training data, in a random order. */
  readonly files: string[];
  /** When to stop recording, in milliseconds since 1970. */
  readonly deadline: number;
  /** When the discovery began. */
  readonly startTime: number;
  readonly phaseDiagnostics: PhaseDiagnostics;
  readonly perfStats: DiscoveryPerformanceStats;
}

/** Records the training data and notes down how that went. */
export async function runRecordingPhase(
  ctx: RecordingContext,
): Promise<RecordedData> {
  const { config, perfStats } = ctx;
  const say = (text: string) => {
    if (shouldLogDiscovery(config)) {
      getLogger().info(`Discovery ${blue(ctx.ID)} ${text}`);
    }
  };

  ctx.phaseDiagnostics.enterPhase("file_processing");
  const recorded = await ctx.discoverStructure.record({
    files: ctx.files,
    sampleRate: config.discoverySampleRate,
    batchSize: config.discoveryBatchSize,
    deadline: ctx.deadline,
    minimumCoverage: config.discoveryMinRecordCoverage,
  });
  const { records, elapsed } = recorded;
  perfStats.filesProcessed = recorded.files;
  perfStats.recordsProcessed = records;
  perfStats.fileProcessingTime = elapsed;
  perfStats.recordPhaseTime = Date.now() - ctx.startTime;
  if (!recorded.complete) return recorded;

  say(
    `scanned ${records.toLocaleString("en-AU")} records from ` +
      `${recorded.files}/${ctx.files.length} files in ${duration(elapsed)}`,
  );
  say(`recorded time ${duration(perfStats.recordPhaseTime)}`);
  return recorded;
}

function duration(milliseconds: number): string {
  return yellow(format(milliseconds, { ignoreZero: true }));
}
