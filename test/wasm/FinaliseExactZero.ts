/**
 * Integration tests for core's narrow `exactZero` finalisation mode through
 * the shared adapter (core Issue #967, NEAT-AI #4266).
 *
 * The adapter is the single owner of exact-zero finalisation in NEAT-AI: core
 * runs the narrow zero-weight prune (f32-underflow weights count as exact
 * zero) with its role, aggregate and last-inbound guards, then the Issue #894
 * fixed-point orphan cleanup. No edge is fabricated (Issue #908), `memetic`
 * survives, and a clean creature answers `noOp`.
 *
 * These tests run against the released bundle; they assert behaviour, not
 * implementation — every structural rule lives in Rust.
 */

import {
  assert,
  assertEquals,
  assertFalse,
  assertNotEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  finaliseExactZero,
  finaliseExactZeroExport,
} from "@wasm/WasmCompactCreature.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { initWasmForTests } from "../_initWasm.ts";

/** Two inputs, one hidden, one output; the hidden's second inbound is zero. */
function zeroEdgeCreature(): CreatureExport {
  return {
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h-1", squash: "LOGISTIC", bias: 0.1 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h-1", weight: 1 },
      { fromUUID: "input-1", toUUID: "h-1", weight: 0 },
      { fromUUID: "h-1", toUUID: "output-0", weight: 1 },
    ],
  };
}

Deno.test("finaliseExactZero - removes exact 0 and -0 weights", async () => {
  await initWasmForTests();

  for (const weight of [0, -0]) {
    const json = zeroEdgeCreature();
    json.synapses[1].weight = weight;
    const result = finaliseExactZeroExport(json);
    assertFalse(
      result.synapses.some((s) => Object.is(s.weight, -0) || s.weight === 0),
      `no ${weight} weight survives`,
    );
    assertEquals(result.synapses.length, 2);
  }
});

Deno.test("finaliseExactZero - a cancelled-to-zero edge goes", async () => {
  await initWasmForTests();
  // The weight arithmetically cancelled to exactly zero (the same-edge case).
  const json = zeroEdgeCreature();
  json.synapses[1].weight = 0.25 - 0.25;
  assertEquals(json.synapses[1].weight, 0);
  const result = finaliseExactZeroExport(json);
  assertEquals(result.synapses.length, 2);
});

Deno.test("finaliseExactZero - an f32-underflow weight counts as exact zero", async () => {
  await initWasmForTests();
  // 1e-46 is non-zero as f64 but reads as 0 in the f32 activation runtime,
  // which is the behaviour the core release defines (core Issue #967).
  const json = zeroEdgeCreature();
  json.synapses[1].weight = 1e-46;
  const result = finaliseExactZeroExport(json);
  assertEquals(result.synapses.length, 2);
  assertFalse(result.synapses.some((s) => s.weight === 0));
});

Deno.test("finaliseExactZero - multi-hop orphan cascade reaches the fixed point", async () => {
  await initWasmForTests();
  const json: CreatureExport = {
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "h-0", squash: "LOGISTIC", bias: 0 },
      { type: "hidden", uuid: "h-1", squash: "LOGISTIC", bias: 0.1 },
      { type: "hidden", uuid: "h-2", squash: "LOGISTIC", bias: 0.2 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h-0", weight: 1 },
      { fromUUID: "h-0", toUUID: "h-1", weight: 1 },
      { fromUUID: "h-1", toUUID: "h-2", weight: 0 },
      { fromUUID: "h-2", toUUID: "output-0", weight: 1 },
      { fromUUID: "input-1", toUUID: "output-0", weight: 1 },
    ],
  };
  const result = finaliseExactZeroExport(json);
  const uuids = new Set(result.neurons.map((n) => n.uuid));
  assertFalse(
    uuids.has("h-0"),
    "h-0 lost its only outward edge via h-1's removal",
  );
  assertFalse(uuids.has("h-1"), "h-1 was stranded by the zero prune");
  assertFalse(
    result.synapses.some((s) => s.weight === 0),
    "no edge is fabricated or left at zero",
  );
});

Deno.test("finaliseExactZero - IF last-role edge and MINIMUM/MAXIMUM inputs stay", async () => {
  await initWasmForTests();
  const json: CreatureExport = {
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "if-1", squash: "IF", bias: 0 },
      { type: "hidden", uuid: "min-1", squash: "MINIMUM", bias: 0 },
      { type: "hidden", uuid: "max-1", squash: "MAXIMUM", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      // The only condition edge: zero, but rule 12 keeps the last of a role.
      { fromUUID: "input-0", toUUID: "if-1", weight: 0, type: "condition" },
      { fromUUID: "input-0", toUUID: "if-1", weight: 1, type: "positive" },
      { fromUUID: "input-0", toUUID: "if-1", weight: 1, type: "negative" },
      // A zero term counts in each aggregate, so these stay.
      { fromUUID: "input-0", toUUID: "min-1", weight: 0 },
      { fromUUID: "input-0", toUUID: "max-1", weight: 0 },
      { fromUUID: "if-1", toUUID: "output-0", weight: 1 },
      { fromUUID: "min-1", toUUID: "output-0", weight: 1 },
      { fromUUID: "max-1", toUUID: "output-0", weight: 1 },
    ],
  };
  const result = finaliseExactZeroExport(json);
  const synapse = (from: string, to: string) =>
    result.synapses.find((s) => s.fromUUID === from && s.toUUID === to);
  assertEquals(
    synapse("input-0", "if-1")?.weight,
    0,
    "rule-12 condition stays",
  );
  assertEquals(
    synapse("input-0", "min-1")?.weight,
    0,
    "MINIMUM zero term stays",
  );
  assertEquals(
    synapse("input-0", "max-1")?.weight,
    0,
    "MAXIMUM zero term stays",
  );
});

// NEAT-AI-core removed the MEAN squash family-wide (NEAT-AI-core #975); a
// creature that still names it is refused, never finalised.
Deno.test("finaliseExactZero - a creature naming the removed MEAN squash is refused", async () => {
  await initWasmForTests();
  const json: CreatureExport = {
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "mean-1", squash: "MEAN", bias: 0 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "mean-1", weight: 1 },
      { fromUUID: "mean-1", toUUID: "output-0", weight: 1 },
    ],
  };
  const error = assertThrows(() => finaliseExactZeroExport(json));
  assertStringIncludes(String(error), "MEAN");
});

Deno.test("finaliseExactZero - a second call answers noOp and keeps the creature", async () => {
  await initWasmForTests();
  const json = zeroEdgeCreature();
  const once = finaliseExactZeroExport(json);
  const creature = Creature.fromJSON(once);
  finaliseExactZero(creature);
  const twice = creature.exportJSON();
  assertEquals(
    new Set(twice.synapses.map((s) => s.weight)),
    new Set(once.synapses.map((s) => s.weight)),
  );
  assertEquals(twice.synapses.length, once.synapses.length, "idempotent");
});

Deno.test("finaliseExactZero - a changed result reloads: uuid recomputed, semanticVersion and tags preserved", async () => {
  await initWasmForTests();
  const json = zeroEdgeCreature();
  json.tags = [{ name: "lineage", value: "keep-me" }];
  const creature = Creature.fromJSON(json);
  // Force a cached uuid, then finalise through the in-place wrapper.
  const startUUID = creature.uuid ??
    (creature.uuid = `cached-${crypto.randomUUID()}`);
  finaliseExactZero(creature);

  assertNotEquals(creature.uuid, startUUID, "uuid is cleared and recomputed");
  assertEquals(creature.semanticVersion, "4.0.0", "semanticVersion preserved");
  assertEquals(
    creature.tags?.find((t) => t.name === "lineage")?.value,
    "keep-me",
    "creature tags preserved",
  );
  assertFalse(
    creature.synapses.some((s) => s.weight === 0),
    "finalised",
  );
});

Deno.test("finaliseExactZeroExport - a marked probe goes even as an output's last inbound", async () => {
  await initWasmForTests();
  const json: CreatureExport = {
    semanticVersion: "4.0.0",
    forwardOnly: true,
    input: 1,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 0 },
    ],
  };

  // Without the mark, the last-inbound guard keeps the zero edge.
  const guarded = finaliseExactZeroExport(json);
  assertEquals(guarded.synapses.length, 1, "guard keeps the edge");

  // With the mark, the caller owns the edge and it goes.
  const probed = finaliseExactZeroExport(json, [
    { fromUUID: "input-0", toUUID: "output-0" },
  ]);
  assertEquals(probed.synapses.length, 0, "marked probe removed");
});

Deno.test("finaliseExactZero - a core refusal raises TopologyError", async () => {
  await initWasmForTests();
  const creature = Creature.fromJSON(zeroEdgeCreature());
  const refusingBundle = () =>
    JSON.stringify({
      ok: false,
      failure: {
        reason: "CLEANUP_REFUSED",
        message: "synthetic refusal",
        malformed: false,
      },
    });
  assertThrows(
    () => finaliseExactZero(creature, [], refusingBundle, null),
    TopologyError,
    "CLEANUP_REFUSED",
  );
  assertThrows(
    () => finaliseExactZero(creature, [], refusingBundle, null),
    TopologyError,
    "synthetic refusal",
  );
});

Deno.test("finaliseExactZero - memetic record survives finalisation", async () => {
  await initWasmForTests();
  const json = zeroEdgeCreature();
  // An export carries memetic in the wire form exportJSON() writes:
  // UUID-keyed weight rows and biases (MemeticWireExport.ts). Core keys its
  // row pruning on those identities, so a runtime-id keyed record here would
  // be read as rows for neurons that do not exist.
  json.memetic = {
    generation: 3,
    score: -1,
    weights: [
      { fromUUID: "input-0", toUUID: "h-1", weight: 1 },
      { fromUUID: "input-1", toUUID: "h-1", weight: 0 },
    ],
    biases: { "h-1": 0.1 },
  } as unknown as CreatureExport["memetic"];
  const result = finaliseExactZeroExport(json);
  const memetic = result.memetic as unknown as {
    generation: number;
    weights: { fromUUID: string; toUUID: string; weight: number }[];
    biases: Record<string, number>;
  };
  assert(memetic !== undefined, "memetic record kept");
  assertEquals(memetic.generation, 3, "generation kept");
  // The removed edge's row is pruned; the record itself stays.
  assertEquals(
    memetic.weights,
    [{ fromUUID: "input-0", toUUID: "h-1", weight: 1 }],
    "removed edge's row pruned, live row kept",
  );
  assertEquals(memetic.biases, { "h-1": 0.1 }, "live neuron's bias kept");
});
