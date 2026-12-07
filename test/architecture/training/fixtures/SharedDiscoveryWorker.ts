// The real trainer and message loop share one isolate with a controlled probe.
import { WorkerProcessor } from "@multithreading/workers/WorkerProcessor.ts";
import { setupWorkerMessageLoop } from "@workers/workerEntryPoint.ts";
import { buildWorkerErrorResponse } from "@multithreading/workers/WorkerErrorResponse.ts";
import { buildWorkerLogMessage } from "@workers/WorkerLogRelay.ts";
import { setTrainDirReporter } from "@architecture/training/TrainDirBackendReport.ts";
import { isRustGpuAvailable } from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";
import type { RequestData } from "@multithreading/workers/WorkerHandler.ts";

{
  const scope = self as unknown as { postMessage(message: unknown): void };
  const finalised = Promise.withResolvers<void>();
  const processor = new WorkerProcessor();
  setTrainDirReporter((level, message) => {
    scope.postMessage(buildWorkerLogMessage(level, message));
    if (message.includes("phase=finalised")) finalised.resolve();
  });
  setupWorkerMessageLoop({
    async process(data: RequestData) {
      if (data.discover) {
        await finalised.promise;
        // This continuation runs before trainDirAsync's result reaches postMessage.
        const available = await isRustGpuAvailable();
        return { taskID: data.taskID, duration: 0, discover: { ID: String(available) } };
      }
      return await processor.process(data);
    },
  }, buildWorkerErrorResponse);
}
