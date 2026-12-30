import { assert } from "@std/assert";
import { DiscoverStructureBase } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructureBase.ts";
import {
  type RecordedData,
  type RecordingRequest,
  recordTrainingData,
} from "@architecture/ErrorGuidedStructuralEvolution/Recording.ts";
import { logDiscoveryDiskUsage } from "@discovery/DiskSpaceMonitor.ts";

/** What a caller of {@link DiscoverStructureRecording.record} decides. */
type RecordingChoices = Pick<
  RecordingRequest,
  "files" | "sampleRate" | "batchSize" | "deadline" | "minimumCoverage"
>;

/** Adds the recording of the training data to the DiscoverStructure coordinator. */
export class DiscoverStructureRecording extends DiscoverStructureBase {
  /** Records what the creature does with the training data in some files. */
  public record(choices: RecordingChoices): Promise<RecordedData> {
    assert(this.initialized, "Not initialized");
    return this.withDataResources(async () => {
      const record = this.deps.recordTrainingData ?? recordTrainingData;
      const recorded = await record({
        creature: this.creature,
        folder: this.tempDir,
        recordsPerChunk: this.rustFlushRecords,
        bytesPerChunk: this.rustFlushBytesThreshold,
        keepChunks: this.disableCleanup,
        ...choices,
      });
      for (const { level, text } of recorded.lines) {
        if (this.loggingEnabled || level === "error") this.log(level, text);
      }

      this.recorded = recorded.complete;
      this.parquetFilePath = recorded.recording;
      this.recordedErrors = Object.fromEntries(
        recorded.errors.map(({ uuid, error }) => [uuid, error]),
      );
      this.combinedRustAnalysis = undefined;
      logDiscoveryDiskUsage(this.tempDir, "after recording");
      return recorded;
    });
  }
}
