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
import { rankFocusNeurons } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryOperations.ts";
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
        if (Deno.env.get("NEAT_TEST_SYNC_DISCOVERY") === "1") {
          const creature = Creature.fromJSON(data.discover.creature);
          try {
            rankFocusNeurons({
              parquetFile: "fixture.parquet",
              creature: creatureToRustFormat(creature.exportJSON()),
            });
          } finally {
            creature.dispose();
          }
          return {
            taskID: data.taskID,
            duration: 0,
            discover: { ID: "ranked" },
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
