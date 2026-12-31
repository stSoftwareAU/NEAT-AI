/**
 * A `train` task whose dataset directory has been removed must fail loudly as
 * the task it is, not be logged and continued past (GRQ #4609).
 *
 * `GRQ-11-nigel-20260901T030250Z.log`:
 *
 * ```
 * Worker processing error: DatasetError: training data directory .tmp/train
 *   disappeared mid-run
 *     at readDatasetDirEntriesSync (DatasetIO.ts:120:13)
 *     at dataFiles (TrainingSetup.ts:60:26)
 *     at trainDir (Training.ts:52:22)
 *   reason: "DIRECTORY_MISSING", path: ".tmp/train"
 * ```
 *
 * `trainDir` cannot pin a directory another process owns, so the contract is
 * the second one: the task fails, names the path, and is classified as a
 * failure the caller counts — never a quietly finished piece of work.
 */

import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import { DatasetError } from "@errors/DatasetError.ts";
import { trainDir } from "@architecture/Training.ts";
import { isFailedTrainWorkerResponse } from "@neat/NeatScheduling.ts";
import { initWasmForTests } from "../_initWasm.ts";
import { TestWorker } from "../_worker.ts";

Deno.test("trainDir names the dataset directory that vanished under it", async () => {
  await initWasmForTests();
  const creature = new Creature(1, 1);
  const dataDir = await Deno.makeTempDir({ prefix: "grq-4609-train-" });
  await Deno.remove(dataDir, { recursive: true });

  try {
    const error = (() => {
      try {
        trainDir(creature, dataDir, {}, Costs.find("MSE"));
        return undefined;
      } catch (e) {
        return e;
      }
    })();

    if (!(error instanceof DatasetError)) {
      throw new Error(
        `expected DatasetError, got ${error?.constructor?.name}: ${error}`,
      );
    }
    assertEquals(error.reason, "DIRECTORY_MISSING");
    assertEquals(error.path, dataDir);
  } finally {
    creature.dispose();
  }
});

Deno.test("trainDir reports a dataDir it cannot read as UNREADABLE", async () => {
  await initWasmForTests();
  const creature = new Creature(1, 1);
  const dataDir = await Deno.makeTempFile({ prefix: "issue-4489-train-" });

  try {
    const error = assertThrows(
      () => trainDir(creature, dataDir, {}, Costs.find("MSE")),
      DatasetError,
    );
    assertEquals(error.reason, "UNREADABLE");
    assertEquals(error.path, dataDir);
    assertStringIncludes(error.message, "Not a directory");
  } finally {
    creature.dispose();
    await Deno.remove(dataDir);
  }
});

Deno.test("a worker's training on a folder that is gone fails, and says why", async () => {
  await initWasmForTests();
  const dataSetDir = await Deno.makeTempDir({ prefix: "grq-4609-worker-" });
  const worker = new TestWorker(dataSetDir, "MSE");
  // Who owns the folder removes it while the training is queued.
  await Deno.remove(dataSetDir, { recursive: true });

  try {
    const response = await worker.train(new Creature(1, 1), {});
    assertEquals(response.error?.name, "DatasetError");
    assertStringIncludes(response.error!.message, dataSetDir);
    assertEquals(response.train, undefined);
    assertEquals(isFailedTrainWorkerResponse(response), true);
  } finally {
    worker.terminate();
  }
});
