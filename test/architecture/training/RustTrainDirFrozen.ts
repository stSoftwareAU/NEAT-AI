/**
 * `trainDir` trains a creature with frozen parts in Rust (Issue #4240).
 *
 * NEAT-AI-Backpropagation #241 leaves a frozen neuron's bias and a frozen
 * synapse's weight bit-identical and keeps the marks, so the `FROZEN` refusal
 * (and its "call `unfreezeAll()` first") is lifted for a library at
 * `FROZEN_MIN_VERSION` or later. An older library would move frozen values, so
 * with one loaded such a creature is still refused, before anything trains.
 *
 * The real-engine case runs on the library the native-engine action restores
 * or builds in CI (Issue #4407); the old-library case uses the in-process
 * double.
 */
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Costs } from "@costs";
import { makeDataDir } from "@architecture/DataSet.ts";
import { trainDir } from "@architecture/Training.ts";
import {
  __installNativeBackpropLibraryForTests,
  closeNativeBackpropLibrary,
  FROZEN_MIN_VERSION,
  parseNativeBackpropCapabilities,
} from "@architecture/training/NativeBackpropLibrary.ts";
import { RustTrainDirError } from "@errors/RustTrainDirError.ts";
import { nativeBackpropDouble } from "./_nativeBackpropDouble.ts";

const FIXTURE_DIR = new URL("../../fixtures/native-backprop/", import.meta.url);

/** Real capability payload, re-versioned to `version`. */
function capabilitiesAt(version: string): string {
  const raw = JSON.parse(
    Deno.readTextFileSync(
      new URL("capabilities-target-error.json", FIXTURE_DIR),
    ),
  ) as Record<string, unknown>;
  return JSON.stringify({ ...raw, version });
}

/** h1 frozen (bias), h1 -> output-0 frozen (weight); the rest may train. */
const FROZEN_CREATURE: CreatureExport = {
  input: 1,
  output: 1,
  forwardOnly: true,
  neurons: [
    {
      type: "hidden",
      uuid: "h1",
      squash: "IDENTITY",
      bias: 0.25,
      frozen: true,
    },
    { type: "hidden", uuid: "h2", squash: "IDENTITY", bias: 0.1 },
    { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
  ],
  synapses: [
    { fromUUID: "input-0", toUUID: "h1", weight: 0.5 },
    { fromUUID: "input-0", toUUID: "h2", weight: 0.5 },
    { fromUUID: "h1", toUUID: "output-0", weight: 0.3, frozen: true },
    { fromUUID: "h2", toUUID: "output-0", weight: 0.3 },
  ],
};

const SAMPLES = [
  { input: new Float32Array([1]), output: new Float32Array([1.5]) },
  { input: new Float32Array([0.5]), output: new Float32Array([0.9]) },
];

function creature(): Creature {
  const c = Creature.fromJSON(structuredClone(FROZEN_CREATURE));
  c.validate();
  return c;
}

function trainFrozen(c: Creature): void {
  const dir = makeDataDir(SAMPLES, SAMPLES.length, {
    input: c.input,
    output: c.output,
  });
  try {
    trainDir(c, dir, {
      iterations: 20,
      trainer: "ordinary",
      learningRate: 0.1,
      learningRateStrategy: "fixed",
      disableRandomSamples: true,
      trainingSampleRate: 1,
      targetError: 0,
    }, Costs.find("MSE"));
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
}

function neuron(exported: CreatureExport, uuid: string) {
  const n = exported.neurons.find((x) => x.uuid === uuid);
  assert(n, `neuron ${uuid}`);
  return n;
}

function synapse(exported: CreatureExport, from: string, to: string) {
  const s = exported.synapses.find((x) =>
    x.fromUUID === from && x.toUUID === to
  );
  assert(s, `synapse ${from} -> ${to}`);
  return s;
}

Deno.test("Issue #4240: a library at FROZEN_MIN_VERSION or later keeps frozen values", () => {
  assertEquals(
    parseNativeBackpropCapabilities(capabilitiesAt(FROZEN_MIN_VERSION)).frozen,
    true,
  );
  assertEquals(
    parseNativeBackpropCapabilities(capabilitiesAt("0.2.0")).frozen,
    true,
  );
  assertEquals(
    parseNativeBackpropCapabilities(capabilitiesAt("1.0.0")).frozen,
    true,
  );
});

Deno.test("Issue #4240: an older or unparseable library version does not keep frozen values", () => {
  for (const version of ["0.1.62", "0.1.9", "0.0.99", "dev", "0.1"]) {
    assertEquals(
      parseNativeBackpropCapabilities(capabilitiesAt(version)).frozen,
      false,
      version,
    );
  }
});

/** Only the synapse h1 -> output-0 frozen. */
function synapseOnly(): Creature {
  const exported = structuredClone(FROZEN_CREATURE);
  delete neuron(exported, "h1").frozen;
  const c = Creature.fromJSON(exported);
  c.validate();
  return c;
}

for (
  const { part, make } of [
    { part: "frozen neuron", make: creature },
    { part: "frozen synapse", make: synapseOnly },
  ]
) {
  Deno.test(`Issue #4240: trainDir refuses a ${part} on an older library and leaves the creature unchanged`, () => {
    closeNativeBackpropLibrary();
    const double = nativeBackpropDouble({
      capabilities: capabilitiesAt("0.1.62"),
      status: 0,
      payload: "{}",
    });
    assert(__installNativeBackpropLibraryForTests(double.handle));
    try {
      const c = make();
      const before = JSON.stringify(c.exportJSON());
      const dir = makeDataDir(SAMPLES, SAMPLES.length, {
        input: c.input,
        output: c.output,
      });
      try {
        const error = assertThrows(
          () => trainDir(c, dir, { iterations: 1 }, Costs.find("MSE")),
          RustTrainDirError,
        );
        assertEquals(error.reason, "FROZEN");
        assertStringIncludes(error.message, part);
        assertStringIncludes(error.message, FROZEN_MIN_VERSION);
      } finally {
        Deno.removeSync(dir, { recursive: true });
      }
      assertEquals(double.received.length, 0, "nothing was sent to train");
      assertEquals(JSON.stringify(c.exportJSON()), before);
    } finally {
      closeNativeBackpropLibrary();
    }
  });
}

Deno.test("Issue #4240: trainDir trains a creature with frozen parts and leaves them bit-identical", () => {
  closeNativeBackpropLibrary();
  const c = creature();
  const before = c.exportJSON();
  trainFrozen(c);
  const after = c.exportJSON();

  // Frozen bias and weight: unchanged to the bit, marks kept.
  assertEquals(neuron(after, "h1").bias, neuron(before, "h1").bias);
  assertEquals(neuron(after, "h1").frozen, true);
  assertEquals(
    synapse(after, "h1", "output-0").weight,
    synapse(before, "h1", "output-0").weight,
  );
  assertEquals(synapse(after, "h1", "output-0").frozen, true);

  // The rest trained.
  assertNotEquals(neuron(after, "h2").bias, neuron(before, "h2").bias);
  assertNotEquals(
    synapse(after, "h2", "output-0").weight,
    synapse(before, "h2", "output-0").weight,
  );
  assertEquals(neuron(after, "h2").frozen, undefined);
  assertEquals(synapse(after, "h2", "output-0").frozen, undefined);
});
