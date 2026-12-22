/**
 * Issue #4363: the per-phase timings that evolve() reports must not go
 * negative when the wall clock steps backwards during a generation (for
 * example an NTP correction).
 */
import { assert, assertGreater } from "@std/assert";
import { stub } from "@std/testing/mock";
import { Creature } from "@creature";
import { Mutation } from "@neat/Mutation.ts";
import type {
  GenerationCompleteEvent,
  TrainingEvent,
} from "@config/TrainingEvent.ts";

/** Every numeric field of `value`, nested objects included, with its path. */
function numericFields(
  value: unknown,
  path: string,
  out: [string, number][] = [],
): [string, number][] {
  if (typeof value === "number") {
    out.push([path, value]);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      numericFields(child, `${path}.${key}`, out);
    }
  }
  return out;
}

Deno.test("EvolvePhaseTiming: phase timings stay non-negative when the wall clock steps back on every reading", async () => {
  const events: GenerationCompleteEvent[] = [];
  const trainingSet = [
    { input: new Float32Array([0, 0]), output: new Float32Array([0]) },
    { input: new Float32Array([1, 1]), output: new Float32Array([1]) },
  ];
  const creature = new Creature(2, 1);

  // Each wall-clock reading is 705 ms earlier than the one before it, so any
  // duration taken as the difference of two Date.now() readings is negative.
  const realNow = Date.now.bind(Date);
  let offsetMs = 0;
  const nowStub = stub(Date, "now", () => {
    offsetMs -= 705;
    return realNow() + offsetMs;
  });

  try {
    await creature.evolveDataSet(trainingSet, {
      mutation: Mutation.FFW,
      iterations: 3,
      targetError: 0.001,
      populationSize: 10,
      threads: 1,
      onTrainingEvent: (event: TrainingEvent) => {
        if (event.kind === "generation_complete") events.push(event);
      },
    });
  } finally {
    nowStub.restore();
  }

  assertGreater(events.length, 0, "Should emit generation_complete events");
  for (const event of events) {
    for (
      const [path, value] of numericFields(event.phaseTiming, "phaseTiming")
    ) {
      assert(
        value >= 0,
        `generation ${event.generation}: ${path} should be non-negative, got ${value}`,
      );
    }
  }
});
