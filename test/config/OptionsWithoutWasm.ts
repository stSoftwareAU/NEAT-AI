/**
 * `createNeatConfig` is how a program checks its options, so it works before
 * the WebAssembly is loaded, and without the permission to load it (Issue
 * #4549). It does need NEAT-AI's own library (Issue #4494).
 */
import { BUILT_IN_COST_NAMES } from "@costs/BuiltInCost.ts";
import {
  costNameToTaskDescriptor,
  OTHER_COST_NAME,
} from "@costs/CostTaskDescriptor.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptions } from "@config/NeatOptions.ts";
import { assertEquals } from "@std/assert";
import { join } from "@std/path/join";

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
    // It may read the folders of the library, and so not the WebAssembly.
    const libraries = [
      Deno.env.get("NEAT_AI_LIB_PATH"),
      join(Deno.env.get("HOME") ?? "", ".cargo", "lib"),
      join("target", "release"),
    ].filter(Boolean).join(",");
    const { stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--no-prompt",
        "--config",
        "./deno.json",
        "--allow-env",
        "--allow-ffi",
        `--allow-read=${libraries}`,
        file,
      ],
    }).output();
    // The library says first where it was loaded from.
    const said = new TextDecoder().decode(stdout).trim().split("\n").at(-1);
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
    const options = { populationSize: 50, costName: name } as NeatOptions;
    const { trainPerGen } = createNeatConfig(options);
    assertEquals(trainPerGen, known ? 10 : 1, name);
  }
});
