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
  readDiscoveryRecords,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts";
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
          if (symbol !== "read_discovery_records_ffi") {
            throw new Error(`Unknown fixture symbol ${symbol}`);
          }
          const result = await readDiscoveryRecords({
            parquet_file: "fixture.parquet",
            neuron_uuid: "output-0",
          });
          return {
            taskID: data.taskID,
            duration: 0,
            discover: { ID: String(result?.success ?? false) },
          };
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
