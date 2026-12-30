/**
 * Issue #3692 — fact-check guard for docs/GPU_ACCELERATION.md and the three
 * sibling docs that repeated its CPU-fallback claim.
 *
 * Four documents told operators that discovery analysis "falls back to CPU"
 * when no GPU adapter is present. It does not: the search goes on without that
 * analysis, "GPU adapter not available", and NEAT-AI-Discovery itself
 * hard-requires a GPU for synapse/neuron analysis. These are "what" tests —
 * each documented claim is exercised against the real code path, so the docs
 * cannot silently drift back.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { createNeatConfig, getGpuBackendInfo } from "../../mod.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import { recordDirectory } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverDirectory.ts";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";

/** Builds a creature with a hidden neuron suitable for discovery analysis. */
function makeTestCreature(): Creature {
  const creature = Creature.fromJSON({
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "hidden-1", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-1", weight: 0.5 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.5 },
      { fromUUID: "input-1", toUUID: "output-0", weight: -0.25 },
    ],
  });
  creature.validate();
  CreatureUtil.makeUUID(creature);
  return creature;
}

Deno.test({
  name:
    "GPU doc — getGpuBackendInfo() is reachable from the package entry point",
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    // The doc's "Query Backend Info" sample must be runnable by a consumer,
    // who can only import from the root specifier (@stsoftware/neat-ai).
    const info = await getGpuBackendInfo();
    assertEquals(typeof info.available, "boolean");
    if (info.available) {
      if (info.backendName) {
        assert(
          ["metal", "vulkan", "dx12", "gl"].includes(
            info.backendName.toLowerCase(),
          ),
          `Unexpected wgpu backend name: ${info.backendName}`,
        );
      }
    } else {
      assertEquals(
        typeof info.reason,
        "string",
        "an unavailable GPU must report why",
      );
    }
  },
});

Deno.test({
  name: "GPU doc — a GPU-less analysis yields no candidates, not CPU results",
  ignore: (await getGpuBackendInfo()).available,
  sanitizeResources: false,
  sanitizeOps: false,
  async fn() {
    const warnings: string[] = [];
    const ignore = () => {};
    const warn = (...parts: unknown[]) => void warnings.push(parts.join(" "));
    const samples = Array.from({ length: 40 }, (_, at) => ({
      input: new Float32Array([at / 40, 1 - at / 40]),
      output: new Float32Array([at % 2]),
    }));
    const data = makeDataDir(samples, samples.length);
    const discoveryBaseDirectory = await Deno.makeTempDir();
    try {
      const found = await recordDirectory(
        makeTestCreature(),
        data,
        createNeatConfig({
          discoveryBaseDirectory,
          discoverySampleRate: 1,
          log: 1,
          logger: { debug: ignore, info: ignore, warn, error: warn },
        }),
      );
      assertEquals(found.analysisOutcome, "native-analysis-unavailable");
      assertEquals(
        [found.addHelpfulSynapses, found.addHelpfulNeurons],
        [undefined, undefined],
        "no CPU path exists — the analysis produces no candidates at all",
      );
    } finally {
      await Deno.remove(discoveryBaseDirectory, { recursive: true });
      await Deno.remove(data, { recursive: true });
    }
    const said = warnings.join("\n");
    assertStringIncludes(said, "synapse/neuron analysis unavailable");
    assertStringIncludes(said, "GPU adapter not available");
  },
});

Deno.test("GPU doc — requireGpu is not a NeatOptions key", () => {
  const config = createNeatConfig({});
  assert(
    !("requireGpu" in config),
    "requireGpu is an internal FFI payload field, not user configuration",
  );
});

Deno.test("GPU doc — the corrected docs keep the false claims out", async () => {
  const forbidden: Array<{ file: string; text: string; why: string }> = [
    {
      file: "docs/GPU_ACCELERATION.md",
      text: "analyzeSynapses",
      why: "no such function exists; the library analyses neurons itself",
    },
    {
      file: "docs/GPU_ACCELERATION.md",
      text: 'from "./RustDiscovery.ts"',
      why: "a relative path no consumer can resolve",
    },
    {
      file: "docs/GPU_ACCELERATION.md",
      text: "NEAT_AI_DISCOVERY_GPU_DEBUG",
      why: "read nowhere in NEAT-AI or NEAT-AI-Discovery",
    },
    {
      file: "docs/GPU_ACCELERATION.md",
      text: "requireGpu: false;",
      why: "presented as a configuration default that no caller can set",
    },
    {
      file: "docs/troubleshooting/DISCOVERY.md",
      text: "continues to run on the CPU path",
      why: "analysis is refused on a GPU-less host",
    },
    {
      file: "docs/DISCOVERY_DIR.md",
      text: "the Rust library handles CPU fallback internally",
      why: "the Rust crate hard-requires a GPU for analysis",
    },
    {
      file: "AGENTS.md",
      text: "with CPU (Central Processing Unit)\n  fallback",
      why: "there is no CPU fallback for discovery analysis",
    },
  ];

  const paths = [...new Set(forbidden.map((f) => f.file))];
  const texts = await Promise.all(
    paths.map((file) =>
      Deno.readTextFile(new URL(`../../${file}`, import.meta.url))
    ),
  );
  const cache = new Map(paths.map((file, i) => [file, texts[i]]));

  for (const { file, text, why } of forbidden) {
    assert(
      !cache.get(file)!.includes(text),
      `${file} still contains "${text}" — ${why}`,
    );
  }
});
