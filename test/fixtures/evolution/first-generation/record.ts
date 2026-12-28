/**
 * Writes `expected.json` from `input.json` and today's TypeScript
 * (Issue #4493).
 *
 *   deno run -A test/fixtures/evolution/first-generation/record.ts && deno fmt test/fixtures/evolution
 */
import {
  EXPECTED,
  type FirstGenerationInput,
  INPUT,
  readJson,
  runFirstGeneration,
} from "../../../evolution/FirstGeneration.ts";

// The test shards load every file under `test/`, this one too.
if (import.meta.main) {
  const generation = await runFirstGeneration(
    readJson<FirstGenerationInput>(INPUT),
  );

  // A neuron or a synapse to a line keeps the file readable.
  const json = JSON.stringify(generation, null, 2).replace(
    /\{[^{}[\]]*\}/g,
    (leaf) => leaf.replace(/\s*\n\s*/g, " "),
  );
  Deno.writeTextFileSync(EXPECTED, `${json}\n`);
}
