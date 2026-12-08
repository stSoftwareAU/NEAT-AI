// The real trainer and message loop share one isolate with a controlled probe.
import { WorkerProcessor } from "@multithreading/workers/WorkerProcessor.ts";
import { setupWorkerMessageLoop } from "@workers/workerEntryPoint.ts";
import { buildWorkerErrorResponse } from "@multithreading/workers/WorkerErrorResponse.ts";
import { buildWorkerLogMessage } from "@workers/WorkerLogRelay.ts";
import { setTrainDirReporter } from "@architecture/training/TrainDirBackendReport.ts";
import {
  closeRustLibrary,
  isRustGpuAvailable,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import {
  mergeDiscoveryParquet,
  rankFocusNeurons,
  readDiscoveryRecords,
  recordDiscovery,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts";
import { creatureToRustFormat } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryInput.ts";
import { Creature } from "@creature";
import type { RequestData } from "@multithreading/workers/WorkerHandler.ts";

if (import.meta.main) {
  const scope = self as unknown as { postMessage(message: unknown): void };
  const finalised = Promise.withResolvers<void>();
  const processor = new WorkerProcessor();
  setTrainDirReporter((level, message) => {
    scope.postMessage(buildWorkerLogMessage(level, message));
    if (message.includes("phase=finalised")) finalised.resolve();
  });
  setupWorkerMessageLoop({
    async process(data: RequestData) {
      if (data.echo?.message === "close-discovery-library") {
        closeRustLibrary();
        return {
          taskID: data.taskID,
          duration: 0,
          echo: { message: "close requested" },
        };
      }
      if (data.discover) {
        await finalised.promise;
        // This continuation runs before trainDirAsync's result reaches postMessage.
        const symbol = Deno.env.get("NEAT_TEST_DISCOVERY_SYMBOL");
        if (symbol !== "check_gpu_available_in_lifecycle") {
          const creature = Creature.fromJSON(data.discover.creature);
          try {
            let result;
            switch (symbol) {
              case "rank_focus_neurons":
                result = await rankFocusNeurons({
                  parquetFile: "fixture.parquet",
                  creature: creatureToRustFormat(creature.exportJSON()),
                });
                break;
              case "read_discovery_records_ffi":
                result = await readDiscoveryRecords({
                  parquet_file: "fixture.parquet",
                  neuron_uuid: "output-0",
                });
                break;
              case "merge_discovery_parquet":
                result = await mergeDiscoveryParquet({
                  outputFile: "combined.parquet",
                  inputFiles: ["fixture.parquet"],
                });
                break;
              case "record_discovery":
                result = await recordDiscovery({
                  creature: creatureToRustFormat(creature.exportJSON()),
                  training_data: [],
                  temp_dir: ".",
                });
                break;
              default:
                throw new Error(`Unknown fixture symbol ${symbol}`);
            }
            return {
              taskID: data.taskID,
              duration: 0,
              discover: { ID: String(result?.success ?? false) },
            };
          } finally {
            creature.dispose();
          }
        }
        const available = await isRustGpuAvailable();
        return {
          taskID: data.taskID,
          duration: 0,
          discover: { ID: String(available) },
        };
      }
      return await processor.process(data);
    },
  }, buildWorkerErrorResponse);
}
