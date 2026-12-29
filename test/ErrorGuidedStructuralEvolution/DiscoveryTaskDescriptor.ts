/**
 * Tests for sending the cost {@link TaskDescriptor} on the discovery wire
 * (Issue #2785).
 *
 * Verifies that the structural cost descriptor is attached to both the
 * `recordDiscovery` and `analyzeParallel` payloads, that built-in costs send
 * their canonical name, and that custom/unknown costs collapse to the neutral
 * `OTHER` descriptor so the real custom name never leaves the process.
 */
import { recordSamples } from "./_recordSamples.ts";
import { stubRecording } from "./_stubRecording.ts";
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { DiscoverStructure } from "@architecture/ErrorGuidedStructuralEvolution/DiscoverStructure.ts";
import { ensureRustCombinedAnalysis } from "@architecture/ErrorGuidedStructuralEvolution/RustAnalysisCache.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import type {
  RustParallelAnalysisInput,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import {
  costNameToTaskDescriptor,
  OTHER_COST_NAME,
} from "@costs/CostTaskDescriptor.ts";
import type { RustWireTaskDescriptor } from "@costs/TaskDescriptorRustWire.ts";
import { initWasmForTests } from "../_initWasm.ts";

function makeCreature(): Creature {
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

function makeTrainingRecords(count: number): DataRecordInterface[] {
  return Array.from({ length: count }, (_, i) => ({
    input: Float32Array.from([i / 10, (i + 1) / 10]),
    output: Float32Array.from([i / 5]),
  }));
}

Deno.test("analyzeParallel carries the configured cost task descriptor (Issue #2785)", async () => {
  await initWasmForTests();
  const creature = makeCreature();
  const analyzeInputs: RustParallelAnalysisInput[] = [];
  const mseDescriptor = costNameToTaskDescriptor("MSE");

  const structure = new DiscoverStructure(
    creature,
    60,
    100,
    {
      isRustDiscoveryEnabled: () => true,
      isRustLibraryAvailable: () => true,
      recordTrainingData: stubRecording(),
      analyzeParallel: (input) => {
        analyzeInputs.push(input);
        return { success: true, helpfulNeurons: [], helpfulSynapses: [] };
      },
      readDiscoveryRecords: () => ({ success: true, records: [] }),
    },
    { taskDescriptor: mseDescriptor },
  );

  try {
    structure.initialize();
    await recordSamples(structure, makeTrainingRecords(5));

    const outputNeuron = creature.neurons.find((n) => n.type === "output");
    assert(outputNeuron, "creature should have an output neuron");

    await structure.ensureRustCombinedAnalysis([outputNeuron.id], true, true);

    assertEquals(
      analyzeInputs.length,
      1,
      "analyzeParallel should be invoked once",
    );
    // Assert the serialised FFI wire shape (Issue #3012). MSE's internal range
    // and squash are both snake_case "unbounded"; the wire must be "Unbounded".
    const wire: RustWireTaskDescriptor =
      JSON.parse(JSON.stringify(analyzeInputs[0])).taskDescriptor;
    assertEquals(wire, {
      targetTopology: "Independent",
      targetRange: "Unbounded",
      outputSquashFamily: "Unbounded",
      numOutputs: 1,
    });
    // Exact regression guard: the snake_case variant must never reach the wire.
    assert(
      !JSON.stringify(analyzeInputs[0]).includes('"unbounded"'),
      'MSE wire must not contain snake_case "unbounded"',
    );
  } finally {
    await structure.cleanUp();
  }
});

Deno.test("ensureRustCombinedAnalysis never leaks a custom cost name, sending OTHER instead (Issue #2785)", async () => {
  const creature = makeCreature();
  // A custom JS cost maps to the neutral OTHER descriptor via the helper.
  const customDescriptor = costNameToTaskDescriptor("my-secret-custom-cost");
  assertEquals(
    customDescriptor.costName,
    OTHER_COST_NAME,
    "custom cost must collapse to OTHER before reaching the wire",
  );

  let capturedInput: RustParallelAnalysisInput | undefined;
  const deps = {
    isRustDiscoveryEnabled: () => true,
    analyzeParallel: (input: RustParallelAnalysisInput) => {
      capturedInput = input;
      return { success: true, helpfulNeurons: [], helpfulSynapses: [] };
    },
  };

  const outputNeuron = creature.neurons.find((n) => n.type === "output");
  assert(outputNeuron);

  await ensureRustCombinedAnalysis(
    creature,
    "/tmp/test.parquet",
    deps as unknown as Parameters<typeof ensureRustCombinedAnalysis>[2],
    undefined,
    undefined,
    [outputNeuron.id],
    true,
    true,
    () => {},
    undefined,
    customDescriptor,
  );

  assert(capturedInput, "analyzeParallel should have been called");
  // The custom cost collapses to the neutral OTHER descriptor on the wire — a
  // PascalCase shape carrying no name (Issue #3012).
  const sent: RustWireTaskDescriptor | undefined =
    JSON.parse(JSON.stringify(capturedInput)).taskDescriptor;
  assertEquals(sent, {
    targetTopology: "Unknown",
    targetRange: "Unbounded",
    outputSquashFamily: "Any",
    numOutputs: 1,
  });
  assert(sent && !("costName" in sent), "wire must not include costName");
  // The raw custom name must not appear anywhere in the serialised payload.
  assert(
    !JSON.stringify(capturedInput).includes("my-secret-custom-cost"),
    "the real custom cost name must never be sent",
  );
});

Deno.test("analyzeParallel omits the descriptor when none is supplied (backward compatible) (Issue #2785)", async () => {
  const creature = makeCreature();
  let capturedInput: RustParallelAnalysisInput | undefined;
  const deps = {
    isRustDiscoveryEnabled: () => true,
    analyzeParallel: (input: RustParallelAnalysisInput) => {
      capturedInput = input;
      return { success: true, helpfulNeurons: [], helpfulSynapses: [] };
    },
  };

  const outputNeuron = creature.neurons.find((n) => n.type === "output");
  assert(outputNeuron);

  await ensureRustCombinedAnalysis(
    creature,
    "/tmp/test.parquet",
    deps as unknown as Parameters<typeof ensureRustCombinedAnalysis>[2],
    undefined,
    undefined,
    [outputNeuron.id],
    true,
    true,
    () => {},
    // no chunk deadline, no descriptor
  );

  assert(capturedInput, "analyzeParallel should have been called");
  assertEquals(
    "taskDescriptor" in capturedInput,
    false,
    "descriptor field stays absent on the wire when not supplied",
  );
});
