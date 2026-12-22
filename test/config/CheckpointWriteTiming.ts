/**
 * Tests for checkpoint write timing in training telemetry.
 *
 * Issue #2251: Verifies that generation_complete events include
 * checkpointWriteMs in phaseTiming when checkpointEveryGeneration is enabled,
 * and that it is undefined when checkpoints are not active.
 *
 * Issue #4357: the wall clock stepping backwards during the write must not
 * make checkpointWriteMs negative.
 */
import { assert, assertEquals } from "@std/assert";
import { emptyDirSync } from "@std/fs";
import { stub } from "@std/testing/mock";
import { Creature } from "@creature";
import type {
  GenerationCompleteEvent,
  TrainingEvent,
} from "@config/TrainingEvent.ts";

Deno.test("checkpointWriteMs present when checkpointEveryGeneration enabled", async () => {
  const events: GenerationCompleteEvent[] = [];

  const trainingSet = [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ];

  const creature = new Creature(2, 1);
  const dir = ".creatures-checkpoint-timing-test";
  emptyDirSync(dir);

  try {
    await creature.evolveDataSet(trainingSet, {
      iterations: 3,
      targetError: 0.001,
      populationSize: 5,
      threads: 1,
      creatureStore: dir,
      checkpointEveryGeneration: true,
      onTrainingEvent: (event: TrainingEvent) => {
        if (event.kind === "generation_complete") {
          events.push(event);
        }
      },
    });

    assert(
      events.length > 0,
      "Should emit at least one generation_complete event",
    );

    for (const event of events) {
      const timing = event.phaseTiming;
      assert(
        timing.checkpointWriteMs !== undefined,
        "checkpointWriteMs should be present when checkpoints are enabled",
      );
      assertEquals(typeof timing.checkpointWriteMs, "number");
      assert(
        timing.checkpointWriteMs! >= 0,
        `checkpointWriteMs should be non-negative, got ${timing.checkpointWriteMs}`,
      );
    }
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("checkpointWriteMs stays non-negative when the wall clock steps back during the write", async () => {
  const events: GenerationCompleteEvent[] = [];

  const trainingSet = [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ];

  const creature = new Creature(2, 1);
  const dir = ".creatures-checkpoint-clock-step-test";
  emptyDirSync(dir);

  // Step the wall clock back 705 ms (the size seen in #4357) each time the
  // checkpoint writer swaps its directory into place, as an NTP correction
  // landing mid-write would.
  const realNow = Date.now.bind(Date);
  const realRename = Deno.rename.bind(Deno);
  let offsetMs = 0;
  let steps = 0;
  const nowStub = stub(Date, "now", () => realNow() + offsetMs);
  const renameStub = stub(
    Deno,
    "rename",
    (from: string | URL, to: string | URL) => {
      offsetMs -= 705;
      steps++;
      return realRename(from, to);
    },
  );

  try {
    await creature.evolveDataSet(trainingSet, {
      iterations: 3,
      targetError: 0.001,
      populationSize: 5,
      threads: 1,
      creatureStore: dir,
      checkpointEveryGeneration: true,
      onTrainingEvent: (event: TrainingEvent) => {
        if (event.kind === "generation_complete") {
          events.push(event);
        }
      },
    });
  } finally {
    renameStub.restore();
    nowStub.restore();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }

  assert(steps > 0, "The checkpoint write should have swapped its directory");
  assert(
    events.length > 0,
    "Should emit at least one generation_complete event",
  );
  for (const event of events) {
    const writeMs = event.phaseTiming.checkpointWriteMs;
    assert(writeMs !== undefined, "checkpointWriteMs should be present");
    assert(
      writeMs >= 0,
      `checkpointWriteMs should be non-negative, got ${writeMs}`,
    );
  }
});

Deno.test("checkpointWriteMs undefined when checkpointEveryGeneration disabled", async () => {
  const events: GenerationCompleteEvent[] = [];

  const trainingSet = [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ];

  const creature = new Creature(2, 1);

  await creature.evolveDataSet(trainingSet, {
    iterations: 3,
    targetError: 0.001,
    populationSize: 5,
    threads: 1,
    onTrainingEvent: (event: TrainingEvent) => {
      if (event.kind === "generation_complete") {
        events.push(event);
      }
    },
  });

  assert(
    events.length > 0,
    "Should emit at least one generation_complete event",
  );

  for (const event of events) {
    const timing = event.phaseTiming;
    assertEquals(
      timing.checkpointWriteMs,
      undefined,
      "checkpointWriteMs should be undefined when checkpoints are not active",
    );
  }
});
