import { assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path/from-file-url";

Deno.test(
  "recordDirectory labels an unavailable discovery library as skipped-discovery-unavailable",
  async () => {
    // A process of its own, because this one has found the library.
    const code = `
const { Creature } = await import("@creature");
const { createNeatConfig } = await import("@config/NeatConfig.ts");
const { recordDirectory } = await import(
  "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts"
);
const result = await recordDirectory(
  new Creature(1, 1),
  "none",
  createNeatConfig({ verbose: true }),
);
console.log(result.analysisOutcome);
`;
    const { stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [
        "eval",
        "--config",
        fromFileUrl(new URL("../../deno.json", import.meta.url)),
        code,
      ],
      env: { NEAT_AI_LIB_PATH: "/nonexistent/libneat_ai.so", NO_COLOR: "1" },
    }).output();
    const said = new TextDecoder().decode(stdout) +
      new TextDecoder().decode(stderr);
    assertStringIncludes(said, "skipped-discovery-unavailable");
    assertStringIncludes(said, "Rust discovery library not available");
  },
);
