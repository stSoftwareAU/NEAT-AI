import { assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  normaliseCreatureExport,
  normalised,
} from "@architecture/NormaliseCreatureExport.ts";
import { runCoreGraphOperation } from "@compact/CoreGraphAdapter.ts";
import { mergeDuplicateSynapses } from "@compact/SynapsePruning.ts";
import { initWasmForTests } from "../_initWasm.ts";

function repairGraph(hiddenId: number, outputId: number): CreatureExport {
  return {
    input: 1,
    output: 1,
    semanticVersion: "4.0.0",
    forwardOnly: true,
    neurons: [
      {
        id: hiddenId,
        uuid: "output-0",
        type: "hidden",
        squash: "IDENTITY",
        bias: 0,
      },
      {
        id: outputId,
        uuid: "output-0",
        type: "output",
        squash: "IDENTITY",
        bias: 0,
      },
    ],
    synapses: [
      {
        fromId: 0,
        toId: hiddenId,
        fromUUID: "input-0",
        toUUID: "output-0",
        weight: 1,
      },
      {
        fromId: hiddenId,
        toId: outputId,
        fromUUID: "output-0",
        toUUID: "output-0",
        weight: 0.5,
      },
    ],
    // Force normalisation past its resolved-ID shortcut, and cover remaps.
    memetic: {
      generation: 1,
      score: -0.5,
      biases: { [hiddenId]: 0.25 },
      weights: {
        0: [{ toId: hiddenId, weight: 0.75 }],
        [hiddenId]: [{ toId: outputId, weight: 0.25 }],
      },
    },
  };
}

for (
  const caller of [
    "normalise",
    "normalised",
    "adapter",
    "mergeDuplicates",
  ] as const
) {
  Deno.test(`${caller} preserves both edges of an ambiguous-UUID repair graph with memetic data`, async () => {
    await initWasmForTests();
    for (
      const [hiddenId, outputId] of [[1_000_000, -1], [Infinity, 1_000_001]]
    ) {
      const source = repairGraph(hiddenId, outputId);
      let result = source;
      switch (caller) {
        case "normalise":
          normaliseCreatureExport(source);
          break;
        case "normalised":
          result = normalised(source);
          assertEquals(result, source);
          break;
        case "adapter":
          result =
            runCoreGraphOperation(source, { mode: "mergeDuplicates" }).creature;
          break;
        case "mergeDuplicates":
          assertEquals(mergeDuplicateSynapses(source), { merged: 0 });
          break;
      }
      const resolvedHiddenId = result.neurons[0].id!;
      assertEquals(result.neurons.map((n) => [n.id, n.uuid]), [
        [resolvedHiddenId, "output-0"],
        [-1, "output-0"],
      ]);
      assertEquals(result.synapses.map((s) => [s.fromId, s.toId, s.weight]), [
        [0, resolvedHiddenId, 1],
        [resolvedHiddenId, -1, 0.5],
      ]);
      // Core owns memetic retention; check normalisation's remapping directly.
      if (caller !== "adapter") {
        assertEquals(result.memetic!.biases, { [resolvedHiddenId]: 0.25 });
        assertEquals(result.memetic!.weights, {
          0: [{ toId: resolvedHiddenId, weight: 0.75 }],
          [resolvedHiddenId]: [{ toId: -1, weight: 0.25 }],
        });
      }
    }
  });
}
