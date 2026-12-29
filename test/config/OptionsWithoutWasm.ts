/**
 * `createNeatConfig` is how a program checks its options, so it works before
 * the WebAssembly is loaded, and without the permission to load it (Issue
 * #4549).
 */
import { BUILT_IN_COST_NAMES } from "@costs/BuiltInCost.ts";
import {
  costNameToTaskDescriptor,
  OTHER_COST_NAME,
} from "@costs/CostTaskDescriptor.ts";
import { resolveDefaultTrainPerGen } from "@config/TrainPerGen.ts";
import { assertEquals } from "@std/assert";

Deno.test("createNeatConfig - needs no WebAssembly", async () => {
  // A program of its own, because the tests have loaded the WebAssembly.
  const code = `import { createNeatConfig } from "@config/NeatConfig.ts";
    const { squashBudget } = createNeatConfig({
      squashBudget: { allowedSquashes: ["IF"] },
    });
    const { trainPerGen } = createNeatConfig({});
    const custom = createNeatConfig({ costName: "MY_COST" }).trainPerGen;
    console.log(JSON.stringify([squashBudget, trainPerGen, custom]));`;
  const file = await Deno.makeTempFile({ dir: ".", suffix: ".ts" });
  try {
    await Deno.writeTextFile(file, code);
    const { stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: ["run", "--no-prompt", "--config", "./deno.json", file],
    }).output();
    const said = new TextDecoder().decode(stdout).trim();
    assertEquals(
      said,
      '[{"allowedSquashes":["IF"],"squashWeights":{},"fixedOutputSquash":""},10,1]',
      new TextDecoder().decode(stderr),
    );
  } finally {
    await Deno.remove(file);
  }
});

Deno.test("trainPerGen scales with the population for each cost that NEAT-AI-core knows", () => {
  const names = [...BUILT_IN_COST_NAMES, "BINARY_CROSS_ENTROPY"];
  for (const name of [...names, "mse", " MSE", "OTHER", "MY_COST", ""]) {
    const known = costNameToTaskDescriptor(name).costName !== OTHER_COST_NAME;
    assertEquals(resolveDefaultTrainPerGen(50, name), known ? 10 : 1, name);
  }
});
