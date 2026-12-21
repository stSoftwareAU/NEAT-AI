/**
 * @module
 *
 * `creatureValidate` has no fallback (Issue #3803): when the NEAT-AI-core
 * bundle cannot be loaded it must **throw**, never quietly report a creature
 * as valid because the rules were never run. That is the worst failure mode
 * this change could have, and it is invisible to every other test — a silent
 * skip would make the whole suite greener, not redder.
 *
 * Proving it needs a process where the bundle really is unavailable, so each
 * case runs a probe in a child `deno run` and asserts on what the probe
 * reports back. Two ways of being unavailable are covered:
 *
 * 1. the module was never initialised (auto-init skipped), and
 * 2. initialisation was attempted and failed — here by denying read access to
 *    `wasm_activation/`, which is the shape a JSR consumer hits.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { dirname, fromFileUrl, resolve } from "@std/path";

const REPO_ROOT = resolve(dirname(fromFileUrl(import.meta.url)), "../..");

/**
 * A probe that validates a healthy topology and prints what happened.
 *
 * Build with real neurons and synapses without importing Creature: its score
 * dependency now initialises WASM for MAGNITUDE_COST at module evaluation.
 * The healthy control checks this same fixture through the real validator.
 */
const PROBE = `
import { setSkipWasmAutoInit } from "@globalAccessors";

if (Deno.args[0] === "skip-auto-init") {
  setSkipWasmAutoInit(true);
}

const { Neuron } = await import("@architecture/Neuron.ts");
const { Synapse } = await import("@architecture/Synapse.ts");
const { inputNeuronId, outputNeuronId } = await import("@architecture/NeuronId.ts");
const { creatureValidate } = await import(
  "@architecture/CreatureValidate.ts"
);

const creature = {
  input: 2,
  output: 1,
  neurons: [],
  synapses: [new Synapse(0, 2, 0.5), new Synapse(1, 2, -0.25)],
  DEBUG: false,
  forwardOnly: true,
};
creature.neurons = [
  new Neuron(inputNeuronId(0), "input", 0, creature),
  new Neuron(inputNeuronId(1), "input", 0, creature),
  new Neuron(outputNeuronId(0), "output", 0.1, creature, "IDENTITY"),
];
creature.neurons.forEach((neuron, index) => neuron.index = index);

try {
  const stats = creatureValidate(creature);
  console.log(JSON.stringify({ outcome: "passed", stats }));
} catch (error) {
  console.log(JSON.stringify({
    outcome: "threw",
    name: error?.name,
    reason: error?.reason,
    message: String(error?.message),
    cause: error?.cause ? String(error.cause) : null,
  }));
}
`;

interface ProbeOutcome {
  outcome: "passed" | "threw";
  name?: string;
  reason?: string;
  message?: string;
  cause?: string | null;
  stats?: Record<string, number>;
}

/** Runs the probe in a child process and returns what it reported. */
async function runProbe(
  mode: "healthy" | "skip-auto-init" | "deny-read",
): Promise<ProbeOutcome> {
  const dir = await Deno.makeTempDir({ prefix: "neat-no-wasm-probe-" });
  const script = `${dir}/probe.ts`;
  await Deno.writeTextFile(script, PROBE);
  try {
    const permissions = mode === "deny-read"
      ? ["--allow-all", `--deny-read=${REPO_ROOT}/wasm_activation`]
      : ["--allow-all"];
    const command = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "--config",
        `${REPO_ROOT}/deno.json`,
        ...permissions,
        script,
        mode,
      ],
      stdout: "piped",
      stderr: "piped",
    });
    const { stdout, stderr } = await command.output();
    const text = new TextDecoder().decode(stdout);
    const line = text.trim().split("\n").filter((l) => l.startsWith("{")).pop();
    assert(
      line,
      `probe printed no verdict.\nstdout: ${text}\nstderr: ${
        new TextDecoder().decode(stderr)
      }`,
    );
    return JSON.parse(line) as ProbeOutcome;
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("creatureValidate no-WASM probe: the same topology validates with WASM", async () => {
  const result = await runProbe("healthy");
  assertEquals(result.outcome, "passed");
  assertEquals(result.stats, {
    input: 2,
    constant: 0,
    hidden: 0,
    output: 1,
    connections: 2,
  });
});

Deno.test(
  "Issue #3803: creatureValidate throws when the bundle was never initialised",
  async () => {
    const result = await runProbe("skip-auto-init");

    assertEquals(
      result.outcome,
      "threw",
      `a creature must never pass validation that did not run: ${
        JSON.stringify(result)
      }`,
    );
    assertEquals(result.name, "WasmError");
    assertEquals(result.reason, "MODULE_NOT_LOADED");
    assertStringIncludes(result.message ?? "", "no TypeScript fallback");
    assertStringIncludes(result.message ?? "", "never initialised");
  },
);

Deno.test(
  "Issue #3803: creatureValidate surfaces the loader error when the bundle cannot be read",
  async () => {
    const result = await runProbe("deny-read");

    assertEquals(
      result.outcome,
      "threw",
      `a creature must never pass validation that did not run: ${
        JSON.stringify(result)
      }`,
    );
    assertEquals(result.name, "WasmError");
    assertEquals(result.reason, "MODULE_NOT_LOADED");
    assertStringIncludes(result.message ?? "", "Underlying load error:");
    assert(
      result.cause !== null && result.cause !== undefined,
      `the loader failure must travel as the cause: ${JSON.stringify(result)}`,
    );
    assertStringIncludes(result.cause, "Requires read access");
  },
);
