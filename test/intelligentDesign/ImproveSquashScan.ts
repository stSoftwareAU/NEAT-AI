import {
  assert,
  assertAlmostEquals,
  assertEquals,
  assertRejects,
} from "@std/assert";
import { Creature } from "@creature";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { scanForSquashImprovements } from "@intelligentDesign/ImproveSquash.ts";
import { twoHidden, withGeluData } from "./fixtures/GeluData.ts";

// The rules of the scan are tested in neat-ai/tests/design.rs.

Deno.test("scanForSquashImprovements finds, writes and scores a better squash", () =>
  withGeluData(async (dataDir, outputDir) => {
    const creature = twoHidden("TANH");
    const before = await Creature.fromJSON(creature).scoreDir(dataDir, {});
    const progress: [number, number][] = [];
    const result = await scanForSquashImprovements({
      creature,
      targetSquash: "GELU",
      outputDir,
      dataDir,
      bestScore: before.score,
      alternativeSquashes: ["Swish", "COMPLEMENT"],
      cpuCount: 2,
      maxImprovements: Infinity,
      onProgress: (done, all) => progress.push([done, all]),
    });

    const { duration, improvements, ...counts } = result;
    assert(duration >= 0);
    assertEquals(counts, {
      tested: 3,
      attempted: 3,
      failed: 0,
      improved: 1,
      errors: [],
      timedOut: false,
    });
    assertEquals(progress.at(-1), [1, 1]);

    const [[uuid, best]] = improvements;
    assertEquals([uuid, best.squash], ["hidden-0", "GELU"]);
    assertEquals(best.path, `${outputDir}/GELU_hidden-0.json`);
    assert(best.message.includes("TANH -> GELU"), best.message);
    const better = Creature.fromJSON(
      JSON.parse(await Deno.readTextFile(best.path)),
    );
    const { score } = await better.scoreDir(dataDir, {});
    assertAlmostEquals(best.score, score, 1e-6);
    assert(score > before.score);
  }));

Deno.test("scanForSquashImprovements has nothing to do when every neuron has the squash", () =>
  withGeluData(async (dataDir, outputDir) => {
    const { duration: _, ...result } = await scanForSquashImprovements({
      creature: twoHidden("GELU"),
      targetSquash: "GELU",
      outputDir,
      dataDir,
      bestScore: 0,
    });
    assertEquals(result, {
      improvements: new Map(),
      tested: 0,
      attempted: 0,
      failed: 0,
      improved: 0,
      errors: [],
      timedOut: false,
    });
  }));

Deno.test("scanForSquashImprovements says what is wrong with its options", () =>
  withGeluData(async (dataDir, outputDir) => {
    const options = {
      creature: twoHidden("TANH"),
      targetSquash: "GELU",
      outputDir,
      dataDir,
      bestScore: 0,
    };
    await assertRejects(
      () => scanForSquashImprovements({ ...options, targetSquash: "NONE" }),
      TopologyError,
      "NONE",
    );
    await assertRejects(
      () => scanForSquashImprovements({ ...options, dataDir: outputDir }),
      DiscoveryError,
      outputDir,
    );
  }));
