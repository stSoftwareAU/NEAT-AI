import type {
  RecordedData,
  recordTrainingData,
} from "@architecture/ErrorGuidedStructuralEvolution/Recording.ts";

/** Stands in for the native recording, with a file that holds no records. */
export function stubRecording(
  recorded: Partial<RecordedData> = {},
): typeof recordTrainingData {
  return async ({ creature, files, folder }) => {
    const recording = `${folder}/merged.parquet`;
    await Deno.writeTextFile(recording, "placeholder");
    return {
      complete: true,
      recording,
      errors: creature.neurons
        .filter(({ type }) => type !== "input")
        .map(({ uuid }) => ({ uuid: uuid ?? "", error: 1 })),
      records: 1,
      files: files.length,
      fileSet: files.length,
      timedOut: false,
      coverage: 1,
      projectedCoverage: null,
      elapsed: 1,
      tooLittle: null,
      lines: [],
      ...recorded,
    };
  };
}
