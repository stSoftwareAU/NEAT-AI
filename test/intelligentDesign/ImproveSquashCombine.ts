import { assert, assertEquals } from "@std/assert";
import type { BestNeuronSquash } from "@intelligentDesign/BestNeuronSquash.ts";
import { combineImprovements } from "@intelligentDesign/ImproveSquash.ts";
import { twoHidden, withGeluData } from "./fixtures/GeluData.ts";

// When which of the two wins is tested in neat-ai/tests/design.rs.

const creature = twoHidden("TANH");

/** An improvement of each hidden neuron, of which the first has `score`. */
async function twoImprovements(folder: string, score: number) {
  const path = `${folder}/best.json`;
  await Deno.writeTextFile(path, JSON.stringify(twoHidden("Swish")));
  return new Map<string, BestNeuronSquash>([
    ["hidden-0", { squash: "GELU", score, path, message: "best" }],
    ["hidden-1", { squash: "Swish", score: -Infinity, path, message: "worse" }],
  ]);
}

Deno.test("combineImprovements returns the creature itself without improvements", () =>
  withGeluData(async (dataDir) => {
    const result = await combineImprovements(creature, new Map(), dataDir, 1);
    assertEquals(result, { creature, message: "No improvements found." });
  }));

Deno.test("combineImprovements returns a single improvement as it was written", () =>
  withGeluData(async (dataDir, folder) => {
    const [first] = await twoImprovements(folder, 2);
    const result = await combineImprovements(
      creature,
      new Map([first]),
      dataDir,
      1,
    );
    const written = JSON.parse(JSON.stringify(twoHidden("Swish")));
    assertEquals(result, { creature: written, message: "best" });
  }));

Deno.test("combineImprovements puts all improvements into one creature", () =>
  withGeluData(async (dataDir, folder) => {
    const improvements = await twoImprovements(folder, -Infinity);
    const { creature: combined, message } = await combineImprovements(
      creature,
      improvements,
      dataDir,
      -Infinity,
    );
    assert(message.startsWith("Combined 2 neurons"), message);
    assertEquals(
      combined.neurons.map(({ squash }) => squash),
      ["GELU", "Swish", "IDENTITY"],
    );
    assertEquals(
      combined.tags?.map(({ name }) => name).sort(),
      ["error", "intelligentDesign", "score"],
    );
  }));

Deno.test("combineImprovements returns the best one when together they do no better", () =>
  withGeluData(async (dataDir, folder) => {
    const { creature: best, message } = await combineImprovements(
      creature,
      await twoImprovements(folder, Infinity),
      dataDir,
      -Infinity,
    );
    assertEquals(message, "Marriage failed, using best individual: best");
    assertEquals(best, {
      ...JSON.parse(JSON.stringify(twoHidden("Swish"))),
      tags: [{ name: "intelligentDesign", value: message }],
    });
  }));
