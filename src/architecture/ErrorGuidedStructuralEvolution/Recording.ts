import type { Creature } from "@creature";
import { exportJSON } from "@creature/CreatureSerialization.ts";
import { discoveryTeardownReason } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import { callNeatAi, callNeatAiAsync } from "@utils/NeatAiLibrary.ts";
import { seedForElsewhere } from "@utils/RandomNumberGenerator.ts";

/** How often to look whether this worker's end has begun, in milliseconds. */
const LOOK_EVERY = 250;

/** What to record, and how. */
export interface RecordingRequest {
  creature: Creature;
  /** The files with the training data, in a random order. */
  files: string[];
  /** Where the recording goes. */
  folder: string;
  /** Which part of each file to record, from 0 to 1. */
  sampleRate: number;
  /** How many samples are read between two looks at the size of a chunk. */
  batchSize: number;
  recordsPerChunk: number;
  bytesPerChunk: number;
  /** Whether to leave the chunks on disk, for looking into a problem. */
  keepChunks: boolean;
  /** When to stop, in milliseconds since 1970. */
  deadline?: number;
  /** Which part of the samples an analysis needs, from 0 to 1. */
  minimumCoverage: number;
}

/** What `neat-ai/src/discovery/recording` recorded. */
export interface RecordedData {
  /** Whether it went well. If not, `lines` has why. */
  complete: boolean;
  /** The Parquet file with the recording, or null if there was no sample. */
  recording: string | null;
  /** The absolute error of each neuron, over the whole recording. */
  errors: { uuid: string; error: number }[];
  /** How many samples were recorded. */
  records: number;
  /** How many files it went through. */
  files: number;
  /** How many files it settled for. */
  fileSet: number;
  timedOut: boolean;
  /** Which part of the samples in those files was recorded. */
  coverage: number;
  /** The part that it last expected to get to, if there was time to tell. */
  projectedCoverage: number | null;
  /** How long it took to go through the files, in milliseconds. */
  elapsed: number;
  /** Why an analysis would only waste its time on this, if so. */
  tooLittle: string | null;
  lines: { level: "debug" | "info" | "warn" | "error"; text: string }[];
}

/**
 * Runs a creature on the training data and records what each neuron does, for
 * the analysis. This thread goes on in the meantime, and stops the recording
 * once the end of this worker has begun.
 */
export async function recordTrainingData(
  { creature, ...request }: RecordingRequest,
): Promise<RecordedData> {
  const { folder } = request;
  const look = setInterval(() => {
    if (discoveryTeardownReason() !== undefined) {
      callNeatAi("discovery.stopRecording", { folder });
    }
  }, LOOK_EVERY);
  try {
    return await callNeatAiAsync("discovery.record", {
      creature: exportJSON(creature),
      seed: seedForElsewhere(),
      ...request,
    });
  } finally {
    clearInterval(look);
  }
}
