/** Supervised evolution: the run in {@link evolveToTheEnd}, on training data. */

import { makeDataDir } from "@architecture/DataSet.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import { createNeatConfig, type NeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import type { Creature } from "@creature";
import { evolveToTheEnd } from "@creature/EvolveRun.ts";
import type { EvolveResult } from "@creature/EvolveRunStatistics.ts";
import { assertEvolveCallerUsable } from "@creature/EvolveTeardown.ts";
import {
  RustTrainDirError,
  type RustTrainDirErrorReason,
} from "@errors/RustTrainDirError.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

/** When a run began, for a test that starts one in the past. */
export interface EvolveDirDeps {
  startTimeMS?: number;
}

/**
 * Evolves `creature` on the training data in `dataSetDir`, and leaves the best
 * creature in it.
 *
 * A run that fails leaves the best creature of the generations that were complete.
 */
export async function evolveDir(
  creature: Creature,
  dataSetDir: string,
  options: NeatOptions,
  deps?: EvolveDirDeps,
): Promise<EvolveResult> {
  assertEvolveCallerUsable(creature, "evolveDir");
  const start = deps?.startTimeMS ?? Date.now();
  return await evolve(
    creature,
    dataSetDir,
    options,
    createNeatConfig(options),
    start,
  );
}

/** Like {@link evolveDir}, on training data that is in memory. */
export async function evolveDataSet(
  creature: Creature,
  dataSet: DataRecordInterface[],
  options: NeatOptions,
): Promise<EvolveResult> {
  assertEvolveCallerUsable(creature, "evolveDataSet");
  const start = Date.now();
  const config = createNeatConfig(options);
  const dataSetDir = makeDataDir(dataSet, config.dataSetPartitionBreak, {
    input: creature.input,
    output: creature.output,
  });
  try {
    return await evolve(creature, dataSetDir, options, config, start);
  } finally {
    await Deno.remove(dataSetDir, { recursive: true });
  }
}

async function evolve(
  creature: Creature,
  data: string,
  options: NeatOptions,
  config: NeatConfig,
  start: number,
): Promise<EvolveResult> {
  assertCanTrain(config);
  return await evolveToTheEnd(creature, options, config, {
    label: "evolveDir",
    start,
    data,
  });
}

/** Refuses a run whose trainings would all be refused, before it does anything. */
function assertCanTrain({ trainPerGen, costName }: NeatConfig): void {
  const { refusal } = callNeatAi<
    { refusal: { reason: RustTrainDirErrorReason; message: string } | null }
  >("evolve.check", { trainPerGen, costName });
  if (refusal) {
    throw new RustTrainDirError(
      `evolveDir: ${refusal.message}`,
      refusal.reason,
    );
  }
}
