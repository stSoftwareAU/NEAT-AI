/** How the evolution tells a training that failed from one that did not (Issue #3780). */
import { assertEquals } from "@std/assert";
import { isFailedTrainWorkerResponse } from "@neat/NeatScheduling.ts";

Deno.test("isFailedTrainWorkerResponse - error field and missing train are failures", () => {
  assertEquals(
    isFailedTrainWorkerResponse({
      taskID: 1,
      duration: 0,
      error: { message: "boom" },
    }),
    true,
  );
  assertEquals(
    isFailedTrainWorkerResponse({
      taskID: 1,
      duration: 0,
    }),
    true,
  );
  assertEquals(
    isFailedTrainWorkerResponse({
      taskID: 1,
      duration: 0,
      train: {
        ID: "error",
        creature: { input: 0, output: 0, neurons: [], synapses: [] },
        error: Number.POSITIVE_INFINITY,
        trace: { input: 0, output: 0, neurons: [], synapses: [] },
      },
    }),
    true,
  );
});

Deno.test("isFailedTrainWorkerResponse - finite successful train is not a failure", () => {
  assertEquals(
    isFailedTrainWorkerResponse({
      taskID: 1,
      duration: 5,
      train: {
        ID: "ok",
        creature: { input: 2, output: 1, neurons: [], synapses: [] },
        error: 0.5,
        trace: { input: 2, output: 1, neurons: [], synapses: [] },
      },
    }),
    false,
  );
});
