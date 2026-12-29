import type { DataRecordInterface } from "@architecture/DataSet.ts";
import type { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import type { RecordedData } from "@architecture/ErrorGuidedStructuralEvolution/Recording.ts";

/** Records every one of `samples`, from a file with them in it. */
export async function recordSamples(
  structure: DiscoverStructure,
  samples: DataRecordInterface[],
): Promise<RecordedData> {
  const file = `${structure.getTempDir()}/samples.bin`;
  await writeSamples(file, samples);
  return await structure.record({
    files: [file],
    sampleRate: 1,
    batchSize: samples.length,
    minimumCoverage: 0,
  });
}

/** Writes `samples` the way that training data is kept. */
export async function writeSamples(
  file: string,
  samples: DataRecordInterface[],
): Promise<void> {
  const numbers = samples.flatMap(({ input, output }) => [...input, ...output]);
  await Deno.writeFile(file, new Uint8Array(Float32Array.from(numbers).buffer));
}
