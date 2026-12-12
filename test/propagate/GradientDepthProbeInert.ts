/**
 * Issue #3972 — the probe must be provably inert.
 *
 * A diagnostic that changes what it measures is worse than no diagnostic. Two
 * things are checked here: the creature handed to the probe is byte-identical
 * afterwards, and the probe does not advance the global RNG, so a seeded run
 * behaves the same whether or not the probe ran first.
 */

import { assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { probeGradientDepth } from "@propagate/GradientDepthProbe.ts";
import {
  createSeededRng,
  getRandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import { initWasmForTests } from "../_initWasm.ts";

function trainable(): CreatureExport {
  return {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h1", squash: "TANH", bias: 0.1 },
      { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: -0.2 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0.05 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h1", weight: 0.4 },
      { fromUUID: "input-1", toUUID: "h1", weight: -0.3 },
      { fromUUID: "h1", toUUID: "h2", weight: 0.7 },
      { fromUUID: "input-1", toUUID: "output-0", weight: 0.2 },
      { fromUUID: "h2", toUUID: "output-0", weight: -0.6 },
    ],
  };
}

const rows: Float32Array[] = Array.from(
  { length: 12 },
  (_, i) => new Float32Array([(i % 5) / 5 - 0.5, (i % 3) / 3 - 0.5]),
);

/** The next few global RNG draws after a seeded start, with or without the probe. */
function drawsAfter(seed: number, probeFirst: boolean): number[] {
  setRandomNumberGenerator(createSeededRng(seed));
  const creature = Creature.fromJSON(trainable());

  if (probeFirst) {
    probeGradientDepth(creature, rows);
  }

  const rng = getRandomNumberGenerator();
  return Array.from({ length: 5 }, () => rng.random());
}

Deno.test("GradientDepthProbe - leaves the creature it profiled untouched", async () => {
  await initWasmForTests();
  const creature = Creature.fromJSON(trainable());
  const before = JSON.stringify(creature.exportJSON());

  probeGradientDepth(creature, rows);

  assertEquals(JSON.stringify(creature.exportJSON()), before);
});

Deno.test("GradientDepthProbe - does not advance the global RNG", async () => {
  await initWasmForTests();

  assertEquals(
    drawsAfter(1234, true),
    drawsAfter(1234, false),
    "the probe advanced the global RNG — it is not inert",
  );
});
