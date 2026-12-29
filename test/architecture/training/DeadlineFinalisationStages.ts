/**
 * A native run stopped by its deadline runs none of the unbounded synchronous
 * finalisation stages (Issue #4394).
 *
 * `trainDirAsync`, the worker's path, runs for real against a native double.
 * Each stage is wrapped through the test seam and charges more than the
 * watchdog grace to a fake finalisation clock. No clock is read.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { Costs } from "@costs";
import { getLogger, setLogger } from "@utils/Logger.ts";
import {
  type DataRecordInterface,
  makeDataDir,
} from "@architecture/DataSet.ts";
import { trainDirAsync } from "@architecture/Training.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { __setFinalisationNowForTests } from "@architecture/training/RustTrainDirBridge.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
  FROZEN_MIN_VERSION,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { setTrainDirReporter } from "@architecture/training/TrainDirBackendReport.ts";
import { __setFinalisationStagesForTests } from "@architecture/training/TrainingTeardown.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import { compactUnused } from "@compact/CompactUnused.ts";
import { TRAINING_TASK_WATCHDOG_GRACE_MS } from "@neat/PerTaskTrainingTimeout.ts";
import { removeSyntheticSynapses } from "@propagate/RemoveSyntheticSynapses.ts";
import { generateSyntheticSynapses } from "@propagate/SyntheticSynapses.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";
import { initWasmForTests } from "../../_initWasm.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

const FIXTURE_DIR = new URL("../../fixtures/native-backprop/", import.meta.url);

function readFixture(name: string): string {
  return Deno.readTextFileSync(new URL(name, FIXTURE_DIR));
}

// The capture's engine, at a version that keeps frozen values (Issue #4240).
const CAPABILITIES = JSON.stringify({
  ...JSON.parse(readFixture("capabilities-new.json")),
  version: FROZEN_MIN_VERSION,
});
const COMPLETED_RESPONSE = readFixture("ffi-response-new-completed.json");
const EXPIRED_RESPONSE = readFixture("ffi-response-new-timed-out-expired.json");

/** A fixed far-future instant (2100-01-01T00:00:00Z). No clock is read. */
const HARD_DEADLINE_TS = 4_102_444_800_000;

/** How long after the deadline the native trainer returns, on the fake clock. */
const RETURNED_LATE_MS = 1000;

/** What one stage adds to the fake clock. */
const STAGE_MS = TRAINING_TASK_WATCHDOG_GRACE_MS + 1;

/** A start early enough that every stage's charge still ends in time. */
const RETURNED_EARLY_MS = -10 * (TRAINING_TASK_WATCHDOG_GRACE_MS + 1);

/** The expired capture's creature plus a second inbound edge to `h2` at zero. */
function chainJson(): CreatureExport {
  const json = JSON.parse(
    (JSON.parse(EXPIRED_RESPONSE) as { bestCreatureJson: string })
      .bestCreatureJson,
  ) as CreatureExport;
  json.synapses.splice(1, 0, {
    fromUUID: "input-0",
    toUUID: "h2",
    weight: 0,
  });
  return json;
}

/** Two adjacent layer pairs with `input-0 -> h2` and `input-1 -> h1` missing. */
function sparseCreature(): Creature {
  return Creature.fromJSON({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0.1 },
      { type: "hidden", uuid: "h2", squash: "TANH", bias: 0.2 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "h2", weight: 0.6 },
      { fromUUID: "h1", toUUID: "output-0", weight: 0.7 },
      { fromUUID: "h2", toUUID: "output-0", weight: 0.8 },
    ],
  });
}

/** The creature as the trainer sees it: synthetic edges in, at weight zero. */
function withSyntheticEdges(creature: Creature): CreatureExport {
  const clone = Creature.fromJSON(creature.exportJSON());
  assertEquals(generateSyntheticSynapses(clone).addedCount, 2);
  return clone.exportJSON();
}

function response(
  fixture: string,
  bestCreatureJson: CreatureExport,
  weightsChanged?: boolean,
): string {
  const change: Record<string, unknown> = {
    bestCreatureJson: JSON.stringify(bestCreatureJson),
  };
  if (weightsChanged !== undefined) {
    const completedEpochs = weightsChanged ? 1 : 0;
    change.timeout = {
      phase: "candidateEvaluation",
      completedEpochs,
      weightsChanged,
      deadlineEpochMs: HARD_DEADLINE_TS,
    };
    change.completedEpochs = completedEpochs;
    change.acceptedEpochs = completedEpochs;
  }
  return JSON.stringify({ ...JSON.parse(fixture), ...change });
}

interface StagedRun {
  result: TrainingResult;
  called: string[];
  finalisedMs: number;
  messages: string[];
}

/** Train with every finalisation stage recorded and charged to the fake clock. */
async function runStaged(
  creature: Creature,
  payload: string,
  syntheticSynapses = false,
  returnedAtMs = RETURNED_LATE_MS,
  compactStage: typeof compactUnused = compactUnused,
): Promise<StagedRun> {
  await initWasmForTests();
  const dataSet: DataRecordInterface[] = [0.5, 1].map((value) => ({
    input: new Float32Array(creature.input).fill(value),
    output: new Float32Array(creature.output).fill(2 * value),
  }));
  const dataDir = makeDataDir(dataSet, dataSet.length, {
    input: creature.input,
    output: creature.output,
  });
  let now = HARD_DEADLINE_TS + returnedAtMs;
  const called: string[] = [];
  const messages: string[] = [];
  const charge = (name: string) => {
    called.push(name);
    now += STAGE_MS;
  };
  closeNativeBackpropLibrary();
  const logger = getLogger();
  try {
    setLogger({
      ...logger,
      info: (...args) => messages.push(args.join(" ")),
    });
    assert(
      __installNativeBackpropLibraryForTests(
        nativeBackpropDouble({
          capabilities: CAPABILITIES,
          status: 0,
          payload,
        }).handle,
      ),
    );
    __setFinalisationNowForTests(() => now);
    __setFinalisationStagesForTests({
      finaliseExactZero: (...args) => {
        charge("finaliseExactZero");
        return finaliseExactZero(...args);
      },
      compactUnused: (...args) => {
        charge("compactUnused");
        return compactStage(...args);
      },
      removeSyntheticSynapses: (...args) => {
        charge("removeSyntheticSynapses");
        return removeSyntheticSynapses(...args);
      },
    });
    setTrainDirReporter((_level, message) => messages.push(message));
    const result = await trainDirAsync(
      creature,
      dataDir,
      {
        iterations: 1,
        disableRandomSamples: true,
        hardDeadlineTS: HARD_DEADLINE_TS,
        syntheticSynapses,
      },
      Costs.find("MSE"),
    );
    const finalised = messages.map((m) =>
      /^\[training-phase\] .*phase=finalised .*msFromDeadline=(-?\d+)/.exec(m)
    ).find((match) => match !== null);
    assert(finalised, "a finalised phase line is reported");
    return { result, called, finalisedMs: Number(finalised[1]), messages };
  } finally {
    setLogger(logger);
    setTrainDirReporter(undefined);
    __setFinalisationStagesForTests();
    __setFinalisationNowForTests();
    closeNativeBackpropLibrary();
    await Deno.remove(dataDir, { recursive: true });
  }
}

for (const weightsChanged of [false, true]) {
  Deno.test(`Issue #4394: a timed-out run runs no finalisation stage (weights ${weightsChanged ? "changed" : "unchanged"})`, async () => {
    const run = await runStaged(
      Creature.fromJSON(chainJson()),
      response(EXPIRED_RESPONSE, chainJson(), weightsChanged),
    );

    // Issue #4394 requires asserting that no stage stub was called.
    assertEquals(run.called, []);
    assertEquals(run.finalisedMs, RETURNED_LATE_MS);
  });
}

Deno.test("Issue #4394: a completed run still runs exact-zero finalisation and compaction", async () => {
  const creature = Creature.fromJSON(chainJson());
  const run = await runStaged(
    creature,
    response(COMPLETED_RESPONSE, chainJson()),
    false,
    RETURNED_EARLY_MS,
  );

  assert(
    !creature.exportJSON().synapses.some((s) =>
      s.fromUUID === "input-0" && s.toUUID === "h2"
    ),
  );
  const compact = run.result.compact;
  assert(compact !== undefined);
  assertEquals(compact.neurons.map((n) => n.uuid), ["output-0"]);
  assertEquals(
    compact.synapses.map((s) => `${s.fromUUID}->${s.toUUID}@${s.weight}`),
    ["input-0->output-0@1"],
  );
  assert(run.finalisedMs > RETURNED_EARLY_MS + TRAINING_TASK_WATCHDOG_GRACE_MS);
});

Deno.test("Issue #4394: a timed-out synthetic run with 0 epochs leaves no synthetic edge", async () => {
  await initWasmForTests();
  const creature = sparseCreature();
  const before = creature.exportJSON();
  const run = await runStaged(
    creature,
    response(EXPIRED_RESPONSE, withSyntheticEdges(creature), false),
    true,
  );

  assertEquals(run.finalisedMs, RETURNED_LATE_MS);
  assertEquals(creature.exportJSON(), before);
});

Deno.test("Issue #4394: a timed-out synthetic run keeps trained probes and drops the zero ones", async () => {
  await initWasmForTests();
  const creature = sparseCreature();
  const trained = withSyntheticEdges(creature);
  const kept = trained.synapses.find((s) =>
    s.fromUUID === "input-0" && s.toUUID === "h2"
  );
  assert(kept !== undefined);
  kept.weight = 0.5;

  const run = await runStaged(
    creature,
    response(EXPIRED_RESPONSE, trained, true),
    true,
  );

  assertEquals(run.finalisedMs, RETURNED_LATE_MS);
  const synapses = creature.exportJSON().synapses;
  assertEquals(
    synapses.find((s) => s.fromUUID === "input-0" && s.toUUID === "h2")?.weight,
    0.5,
  );
  assert(!synapses.some((s) => s.fromUUID === "input-1" && s.toUUID === "h1"));
  assertEquals(synapses.length, 5);
  const pair = (s: { fromUUID?: string; toUUID?: string }) =>
    `${s.fromUUID}->${s.toUUID}`;
  assertEquals(run.result.trace.synapses.map(pair), synapses.map(pair));
  creature.validate();
});

Deno.test("Issue #4394: a completed synthetic run still removes the untrained probes", async () => {
  await initWasmForTests();
  const creature = sparseCreature();
  const run = await runStaged(
    creature,
    response(COMPLETED_RESPONSE, withSyntheticEdges(creature)),
    true,
    RETURNED_EARLY_MS,
  );

  const synapses = creature.exportJSON().synapses;
  assert(!synapses.some((s) => s.fromUUID === "input-0" && s.toUUID === "h2"));
  assert(!synapses.some((s) => s.fromUUID === "input-1" && s.toUUID === "h1"));
  assert(run.finalisedMs > RETURNED_EARLY_MS + TRAINING_TASK_WATCHDOG_GRACE_MS);
});

/** The deadline passes while the first stage is running. */
const EXPIRES_IN_FIRST_STAGE_MS = -1;

/** The chain creature with a frozen weight and tags to carry through. */
function markedChainJson(): CreatureExport {
  const json = chainJson();
  json.synapses[0].frozen = true;
  json.neurons[0].tags = [{ name: "kept", value: "yes" }];
  return json;
}

Deno.test("Issue #4489: a deadline passing in the first finalisation stage starts no later one", async () => {
  const creature = Creature.fromJSON(markedChainJson());
  const run = await runStaged(
    creature,
    response(COMPLETED_RESPONSE, markedChainJson()),
    false,
    EXPIRES_IN_FIRST_STAGE_MS,
  );

  assertEquals(run.finalisedMs, EXPIRES_IN_FIRST_STAGE_MS + STAGE_MS);
  assertEquals(run.result.compact, undefined);
  const completed = JSON.parse(COMPLETED_RESPONSE) as {
    bestMeasure: { kind: string; mse: number };
  };
  assertEquals(run.result.error, completed.bestMeasure.mse);
  assertEquals(run.result.bestMeasure, "full");
  assertEquals(run.result.timedOut, false);
  const trained = creature.exportJSON();
  assertEquals(
    trained.synapses.map((s) => s.weight),
    markedChainJson().synapses.filter((s) => s.weight !== 0).map((s) =>
      s.weight
    ),
  );
  assertEquals(trained.synapses[0].frozen, true);
  assertEquals(trained.neurons[0].tags, [{ name: "kept", value: "yes" }]);
  creature.validate();
});

Deno.test("Issue #4489: a synthetic run expiring in the first stage leaves no untrained probe", async () => {
  await initWasmForTests();
  const creature = sparseCreature();
  const run = await runStaged(
    creature,
    response(COMPLETED_RESPONSE, withSyntheticEdges(creature)),
    true,
    EXPIRES_IN_FIRST_STAGE_MS,
  );

  assertEquals(run.finalisedMs, EXPIRES_IN_FIRST_STAGE_MS + STAGE_MS);
  assertEquals(run.result.compact, undefined);
  const synapses = creature.exportJSON().synapses;
  assertEquals(synapses.length, 4);
  const pair = (s: { fromUUID?: string; toUUID?: string }) =>
    `${s.fromUUID}->${s.toUUID}`;
  assertEquals(run.result.trace.synapses.map(pair), synapses.map(pair));
  creature.validate();
});

Deno.test("Issue #4489: a completed run that returns after the deadline runs no unbounded stage", async () => {
  const run = await runStaged(
    Creature.fromJSON(chainJson()),
    response(COMPLETED_RESPONSE, chainJson()),
  );

  assertEquals(run.result.compact, undefined);
  assertEquals(run.result.timedOut, false);
  assertEquals(run.finalisedMs, RETURNED_LATE_MS);
});

/** Time remains after exact-zero finalisation; compaction then uses it up. */
const EXPIRES_IN_SECOND_STAGE_MS = -(STAGE_MS + 1);

/** A compaction stage that finds nothing, leaving only the fallback. */
const compactsNothing: typeof compactUnused = () => undefined;

Deno.test("Issue #4489: a deadline passing in a compaction that finds nothing starts no fallback", async () => {
  // With time to spare, the fallback alone gives this creature a compact copy.
  const inTime = await runStaged(
    Creature.fromJSON(markedChainJson()),
    response(COMPLETED_RESPONSE, markedChainJson()),
    false,
    RETURNED_EARLY_MS,
    compactsNothing,
  );
  assert(inTime.result.compact !== undefined);

  const creature = Creature.fromJSON(markedChainJson());
  const run = await runStaged(
    creature,
    response(COMPLETED_RESPONSE, markedChainJson()),
    false,
    EXPIRES_IN_SECOND_STAGE_MS,
    compactsNothing,
  );

  assertEquals(run.finalisedMs, EXPIRES_IN_SECOND_STAGE_MS + 2 * STAGE_MS);
  assertEquals(run.result.compact, undefined);
  assertEquals(
    creature.exportJSON().synapses.map((s) => s.weight),
    markedChainJson().synapses.filter((s) => s.weight !== 0).map((s) =>
      s.weight
    ),
  );
  assert(
    run.messages.some((m) => m.includes("deadline passed during finalisation")),
    run.messages.join("\n"),
  );
});

Deno.test("Issue #4489: expiry after successful compaction returns the measured creature without starting validation", async () => {
  const compacted = Creature.fromJSON({
    input: 1,
    output: 1,
    semanticVersion: "4.0.0",
    forwardOnly: true,
    neurons: [{
      uuid: "output-0",
      type: "output",
      squash: "IDENTITY",
      bias: 0,
    }],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 1 }],
  });
  compacted.validate();
  const compactStage: typeof compactUnused = () => compacted;
  const early = await runStaged(
    Creature.fromJSON(chainJson()),
    response(COMPLETED_RESPONSE, chainJson()),
    false,
    RETURNED_EARLY_MS,
    compactStage,
  );
  assertEquals(early.result.compact?.synapses.map((s) => s.weight), [1]);
  const creature = Creature.fromJSON(chainJson());
  const run = await runStaged(
    creature,
    response(COMPLETED_RESPONSE, chainJson()),
    false,
    EXPIRES_IN_SECOND_STAGE_MS,
    compactStage,
  );

  assertEquals(run.result.compact, undefined);
  assertEquals(
    run.result.error,
    JSON.parse(COMPLETED_RESPONSE).bestMeasure.mse,
  );
  assertEquals(run.result.bestMeasure, "full");
  assertEquals(creature.exportJSON().synapses.map((s) => s.weight), [1, 1, 1]);
  creature.validate();
});
