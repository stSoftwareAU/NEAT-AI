/**
 * A native run stopped by its deadline runs none of the unbounded synchronous
 * finalisation stages (Issue #4394).
 *
 * Each case gives `packageTrainingResult` the end of a run. Each stage is
 * wrapped through the test seam and charges more than the watchdog grace to a
 * fake finalisation clock. No clock is read.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { getLogger, setLogger } from "@utils/Logger.ts";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  __setFinalisationNowForTests,
  packageTrainingResult,
} from "@architecture/training/RustTrainDirBridge.ts";
import type { TrainingRun } from "@architecture/training/RustTrainingPolicy.ts";
import { prepareTraining } from "@architecture/training/TrainingSetup.ts";
import { setTrainDirReporter } from "@architecture/training/TrainDirBackendReport.ts";
import { __setFinalisationStagesForTests } from "@architecture/training/TrainingTeardown.ts";
import type { TrainingResult } from "@architecture/training/TrainingTypes.ts";
import { compactUnused } from "@compact/CompactUnused.ts";
import { TRAINING_TASK_WATCHDOG_GRACE_MS } from "@neat/PerTaskTrainingTimeout.ts";
import { removeSyntheticSynapses } from "@propagate/RemoveSyntheticSynapses.ts";
import { generateSyntheticSynapses } from "@propagate/SyntheticSynapses.ts";
import { finaliseExactZero } from "@wasm/WasmCompactCreature.ts";
import { initWasmForTests } from "../../_initWasm.ts";

/** A fixed far-future instant (2100-01-01T00:00:00Z). No clock is read. */
const HARD_DEADLINE_TS = 4_102_444_800_000;

/** How long after the deadline the trainer returns, on the fake clock. */
const RETURNED_LATE_MS = 1000;

/** What one stage adds to the fake clock. */
const STAGE_MS = TRAINING_TASK_WATCHDOG_GRACE_MS + 1;

/** A start early enough that every stage's charge still ends in time. */
const RETURNED_EARLY_MS = -10 * (TRAINING_TASK_WATCHDOG_GRACE_MS + 1);

/** What the run ends with. */
const ERROR = 0.3845915356043993;

/** Three neurons in a row, and a second inbound edge to `h2` at zero. */
function chainJson(): CreatureExport {
  return {
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "IDENTITY", bias: 0 },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 1 },
      { fromUUID: "input-0", toUUID: "h2", weight: 0 },
      { fromUUID: "h1", toUUID: "h2", weight: 1 },
      { fromUUID: "h2", toUUID: "output-0", weight: 1 },
    ],
  };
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

/** A run that trained its one epoch. */
function completed(creature: CreatureExport): TrainingRun {
  return {
    outcome: {
      iteration: 1,
      error: ERROR,
      timedOut: false,
      bestMeasure: "full",
      finalisation: "full",
    },
    creature,
  };
}

/** A run that its deadline stopped, before or after it had learnt something. */
function expired(
  creature: CreatureExport,
  weightsChanged: boolean,
): TrainingRun {
  return {
    outcome: {
      iteration: weightsChanged ? 1 : 0,
      error: null,
      timedOut: true,
      bestMeasure: "unmeasured",
      finalisation: weightsChanged ? "stopped" : "input",
    },
    creature: weightsChanged ? creature : undefined,
  };
}

interface StagedRun {
  result: TrainingResult;
  called: string[];
  finalisedMs: number;
  messages: string[];
}

/** End `run` with every finalisation stage recorded and charged to the fake clock. */
async function runStaged(
  creature: Creature,
  run: TrainingRun,
  syntheticSynapses = false,
  returnedAtMs = RETURNED_LATE_MS,
  compactStage: typeof compactUnused = compactUnused,
): Promise<StagedRun> {
  await initWasmForTests();
  let now = HARD_DEADLINE_TS + returnedAtMs;
  const called: string[] = [];
  const messages: string[] = [];
  const charge = (name: string) => {
    called.push(name);
    now += STAGE_MS;
  };
  const logger = getLogger();
  try {
    setLogger({
      ...logger,
      info: (...args) => messages.push(args.join(" ")),
    });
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
    const setup = prepareTraining(creature, {
      iterations: 1,
      disableRandomSamples: true,
      hardDeadlineTS: HARD_DEADLINE_TS,
      syntheticSynapses,
    }, "abcd1234");
    const result = packageTrainingResult(creature, setup, run);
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
  }
}

for (const weightsChanged of [false, true]) {
  Deno.test(`Issue #4394: a timed-out run runs no finalisation stage (weights ${weightsChanged ? "changed" : "unchanged"})`, async () => {
    const run = await runStaged(
      Creature.fromJSON(chainJson()),
      expired(chainJson(), weightsChanged),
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
    completed(chainJson()),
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
    expired(withSyntheticEdges(creature), false),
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
    expired(trained, true),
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
    completed(withSyntheticEdges(creature)),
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
    completed(markedChainJson()),
    false,
    EXPIRES_IN_FIRST_STAGE_MS,
  );

  assertEquals(run.finalisedMs, EXPIRES_IN_FIRST_STAGE_MS + STAGE_MS);
  assertEquals(run.result.compact, undefined);
  assertEquals(run.result.error, ERROR);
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
    completed(withSyntheticEdges(creature)),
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
    completed(chainJson()),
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
    completed(markedChainJson()),
    false,
    RETURNED_EARLY_MS,
    compactsNothing,
  );
  assert(inTime.result.compact !== undefined);

  const creature = Creature.fromJSON(markedChainJson());
  const run = await runStaged(
    creature,
    completed(markedChainJson()),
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
    completed(chainJson()),
    false,
    RETURNED_EARLY_MS,
    compactStage,
  );
  assertEquals(early.result.compact?.synapses.map((s) => s.weight), [1]);
  const creature = Creature.fromJSON(chainJson());
  const run = await runStaged(
    creature,
    completed(chainJson()),
    false,
    EXPIRES_IN_SECOND_STAGE_MS,
    compactStage,
  );

  assertEquals(run.result.compact, undefined);
  assertEquals(run.result.error, ERROR);
  assertEquals(run.result.bestMeasure, "full");
  assertEquals(creature.exportJSON().synapses.map((s) => s.weight), [1, 1, 1]);
  creature.validate();
});
