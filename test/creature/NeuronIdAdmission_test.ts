import { assert, assertEquals, assertThrows } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  ensureIdAbove,
  nextNeuronId,
  resetHiddenNeuronIdCounterForTesting,
} from "@architecture/NeuronId.ts";
import { removeHiddenNeuron } from "@compact/OrphanedNeuronCleanup.ts";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";
import { exportCheckpoint, importCheckpoint } from "@transfer/Checkpoint.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { fineTuneImprovementCooperatively } from "@blackbox/FineTune.ts";
import { restoreSource } from "@blackbox/RestoreSource.ts";
import {
  exportJSONWithRuntimeIds,
  populateRuntimeIdsFromCreature,
} from "@architecture/PopulateRuntimeIdsFromCreature.ts";
import { initWasmForTests } from "../_initWasm.ts";

function fixture(
  id: unknown,
  type: "hidden" | "constant" = "hidden",
): CreatureExport {
  return {
    input: 1,
    output: 1,
    semanticVersion: "4.0.0",
    forwardOnly: true,
    neurons: [
      {
        type,
        uuid: "admission-neuron",
        id: id as number,
        bias: 0.25,
        ...(type === "hidden" ? { squash: "IDENTITY" } : {}),
      },
      { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY", id: -1 },
    ],
    synapses: [
      ...(type === "hidden"
        ? [{
          fromUUID: "input-0",
          toUUID: "admission-neuron",
          fromId: 0,
          toId: id as number,
          weight: 0.5,
        }]
        : []),
      {
        fromUUID: "admission-neuron",
        toUUID: "output-0",
        fromId: id as number,
        toId: -1,
        weight: 0.75,
      },
    ],
  };
}

function assertAllocatorHealthy(): void {
  const a = nextNeuronId();
  const b = nextNeuronId();
  assert(Number.isSafeInteger(a) && a >= 1_000_000 && b <= 2_147_483_647);
  assertEquals(b, a + 1);
  const unrelated = Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [{
      type: "output",
      uuid: "output-0",
      bias: 0,
      squash: "IDENTITY",
    }],
    synapses: [{ fromUUID: "input-0", toUUID: "output-0", weight: 1 }],
    semanticVersion: "4.0.0",
    forwardOnly: true,
  });
  assert(takeMutationTurn(unrelated, [{ operator: "ADD_NODE" }]).changed);
  unrelated.validate();
}

Deno.test("Creature.fromJSON and importCheckpoint isolate malformed structural IDs", async () => {
  await initWasmForTests();
  const checkpoint = exportCheckpoint(new Creature(1, 1));
  const invalid = [
    2_147_483_647,
    9_007_199_254_740_992,
    JSON.parse("1e999"),
    -Infinity,
    NaN,
    "2147483647",
    null,
    {},
    [],
    true,
    1_000_000.5,
    -1,
    0,
    999_999,
    2_000_000_000,
  ];
  try {
    for (const id of invalid) {
      for (const type of ["hidden", "constant"] as const) {
        for (const checkpointLoad of [false, true]) {
          const json = fixture(id, type);
          const loaded = checkpointLoad
            ? importCheckpoint({ ...checkpoint, creature: json })
            : Creature.fromJSON(json);
          assertAllocatorHealthy();
          assert(
            loaded.neurons[1].id >= 1_000_000 &&
              loaded.neurons[1].id < 2_000_000_000,
          );
          if (checkpointLoad) {
            assertEquals(json.synapses.at(-1)?.fromId, loaded.neurons[1].id);
            assertEquals(json.synapses.at(-1)?.toId, -1);
            if (type === "hidden") assertEquals(json.synapses[0].fromId, 0);
          }
          assertEquals(loaded.neurons[1].uuid, "admission-neuron");
          assertEquals(loaded.semanticVersion, "4.0.0");
          assertEquals(loaded.synapses.at(-1)?.from, 1);
          loaded.validate();
        }
      }
    }
  } finally {
    resetHiddenNeuronIdCounterForTesting();
  }
});

Deno.test("rejected creature loads cannot poison later neuron allocation", () => {
  try {
    const checkpoint = exportCheckpoint(new Creature(1, 1));
    for (const checkpointLoad of [false, true]) {
      const json = fixture(Infinity);
      json.synapses[0].weight = NaN;
      const error = assertThrows(
        () =>
          checkpointLoad
            ? importCheckpoint({ ...checkpoint, creature: json })
            : Creature.fromJSON(json),
        TopologyError,
      );
      assertEquals(error.reason, "INVALID_SYNAPSE_WEIGHT");
      assertAllocatorHealthy();
    }
  } finally {
    resetHiddenNeuronIdCounterForTesting();
  }
});

Deno.test("structural ID admission preserves valid boundaries and rejects unsafe ID-only snapshots", () => {
  try {
    for (const id of [1_000_000, 1_999_999_999]) {
      const json = fixture(id);
      delete json.neurons[0].uuid;
      delete json.synapses[0].toUUID;
      delete json.synapses[1].fromUUID;
      const loaded = Creature.fromJSON(json, true);
      assertEquals(loaded.neurons[1].id, id);
      assertEquals(loaded.neurons[1].uuid, `legacy-neuron-${id}`);
      assertAllocatorHealthy();
    }
    const json = fixture(Infinity);
    delete json.neurons[0].uuid;
    const error = assertThrows(() => Creature.fromJSON(json), TopologyError);
    assertEquals(error.reason, "INVALID_STATE");
    assertAllocatorHealthy();
  } finally {
    resetHiddenNeuronIdCounterForTesting();
  }
});

Deno.test("ensureIdAbove ignores inadmissible IDs", () => {
  try {
    const before = nextNeuronId();
    for (
      const id of [Infinity, NaN, 2_147_483_647, 2_000_000_000, 1_000_000.5]
    ) ensureIdAbove(id);
    assertEquals(nextNeuronId(), before + 1);
  } finally {
    resetHiddenNeuronIdCounterForTesting();
  }
});

Deno.test("ID remapping preserves numeric synapses and memetic ancestry on both import paths", async () => {
  await initWasmForTests();
  const checkpoint = exportCheckpoint(new Creature(1, 1));
  for (const suppliedId of [2_147_483_647, "2147483647", Infinity, NaN]) {
    for (const ancestryOnly of [false, true]) {
      for (const checkpointLoad of [false, true]) {
        const json = fixture(suppliedId);
        for (const synapse of json.synapses) {
          delete synapse.fromUUID;
          delete synapse.toUUID;
        }
        const snapshot = {
          generation: 1,
          score: -0.5,
          biases: { [String(suppliedId)]: 0.125 },
          weights: {
            0: [{ toId: suppliedId as number, weight: 0.25 }],
            [String(suppliedId)]: [{ toId: -1, weight: 0.375 }],
          },
        };
        json.memetic = {
          ...snapshot,
          ...(ancestryOnly ? { biases: {}, weights: {} } : {}),
          ancestry: [structuredClone(snapshot)],
        };
        const loaded = checkpointLoad
          ? importCheckpoint({ ...checkpoint, creature: json })
          : Creature.fromJSON(json, true);
        const id = loaded.neurons[1].id;
        assertEquals(loaded.synapses.map((s) => [s.from, s.to, s.weight]), [[
          0,
          1,
          0.5,
        ], [1, 2, 0.75]]);
        if (ancestryOnly) {
          assertEquals(loaded.memetic!.biases, {});
          assertEquals(loaded.memetic!.weights, {});
        }
        for (
          const data of [
            ...(ancestryOnly ? [] : [loaded.memetic!]),
            loaded.memetic!.ancestry![0],
          ]
        ) {
          assertEquals(data.biases, { [id]: 0.125 });
          assertEquals(data.weights, {
            0: [{ toId: id, weight: 0.25 }],
            [id]: [{ toId: -1, weight: 0.375 }],
          });
        }
        assertEquals(loaded.exportJSON().neurons[0].uuid, "admission-neuron");
      }
    }
  }
});

Deno.test("checkpoint normalisation checks already-resolved numeric-only endpoints", async () => {
  await initWasmForTests();
  const checkpoint = exportCheckpoint(new Creature(1, 1));
  const json = fixture(Infinity);
  for (const synapse of json.synapses) {
    delete synapse.fromUUID;
    delete synapse.toUUID;
  }
  const loaded = importCheckpoint({ ...checkpoint, creature: json });
  assertEquals(loaded.synapses.map((s) => [s.from, s.to]), [[0, 1], [1, 2]]);
  assertAllocatorHealthy();
});

Deno.test("external imports resolve UUID endpoints before conflicting numeric handles", async () => {
  await initWasmForTests();
  const checkpoint = exportCheckpoint(new Creature(1, 1));
  for (const checkpointLoad of [false, true]) {
    const json = fixture(1_000_000);
    // Numeric handles describe the opposite edges; UUIDs own wire identity.
    json.synapses[0].fromId = 1_000_000;
    json.synapses[0].toId = -1;
    json.synapses[1].fromId = 0;
    json.synapses[1].toId = 1_000_000;
    json.memetic = { generation: 1, score: -0.5, biases: {}, weights: {} };
    const loaded = checkpointLoad
      ? importCheckpoint({ ...checkpoint, creature: json })
      : Creature.fromJSON(json, true);
    assertEquals(loaded.synapses.map((s) => [s.from, s.to, s.weight]), [
      [0, 1, 0.5],
      [1, 2, 0.75],
    ]);
  }
});

Deno.test("checkpoint freezes follow structural IDs across both import shapes", async () => {
  await initWasmForTests();
  for (const targetInputCount of [1, 2]) {
    const checkpoint = {
      ...exportCheckpoint(new Creature(1, 1)),
      version: "1.0.0" as const,
      frozenNeuronUuids: undefined,
      creature: fixture(5001),
      frozenNeuronIds: [5001],
      frozenSynapseKeys: ["0->5001", "5001->-1:"],
    };
    const loaded = importCheckpoint(checkpoint, { targetInputCount });
    assert(loaded.neurons[targetInputCount].frozen);
    assertEquals(loaded.synapses.map((s) => s.frozen), [true, true]);
    assert(importCheckpoint(checkpoint).neurons[1].frozen);
  }
});

Deno.test("legacy memetic maps tolerate non-array values in snapshots and ancestry", () => {
  for (const nested of [false, true]) {
    for (const remap of [false, true]) {
      const json = fixture(5001);
      const snapshot = {
        generation: 1,
        score: -0.5,
        biases: {},
        weights: {
          0: nested ? {} : null,
          ...(remap ? { 5001: [{ toId: -1, weight: 0.375 }] } : {}),
        },
      };
      json.memetic = JSON.parse(
        JSON.stringify(
          nested
            ? { ...snapshot, weights: {}, ancestry: [snapshot] }
            : snapshot,
        ),
      );
      const loaded = Creature.fromJSON(json);
      const data = nested ? loaded.memetic?.ancestry?.[0] : loaded.memetic;
      assert(data);
      if (remap) {
        assertEquals(data.weights[loaded.neurons[1].id], [{
          toId: -1,
          weight: 0.375,
        }]);
      }
    }
  }
});

Deno.test("removeHiddenNeuron keeps live handles outside the supplied ID range", async () => {
  await initWasmForTests();
  try {
    // An admitted file moves the counter to the top of the supplied range.
    Creature.fromJSON(fixture(1_999_999_999));
    // 42 stands for a handle given in-process, for example by CRISPR DNA.
    for (const smallHandle of [undefined, 42]) {
      for (const withMemetic of [false, true]) {
        for (const removeFirst of [false, true]) {
          const creature = Creature.fromJSON(fixture(1_000_000));
          assert(
            takeMutationTurn(creature, [{ operator: "ADD_NODE" }]).changed,
          );
          assert(
            takeMutationTurn(creature, [{ operator: "ADD_NODE" }]).changed,
          );
          const added = creature.neurons.filter((n) =>
            n.type === "hidden" && n.uuid !== "admission-neuron"
          );
          assertEquals(added.length, 2);
          assert(added.every((n) => n.id >= 2_000_000_000));
          // AddNeuron picks random endpoints. Give both their own path from
          // input to output so neither depends on the other.
          const output = creature.neurons.at(-1)!;
          for (const n of added) {
            if (!creature.getSynapse(0, n.index)) {
              creature.connect(0, n.index, 0.5);
            }
            if (!creature.getSynapse(n.index, output.index)) {
              creature.connect(n.index, output.index, 0.5);
            }
          }
          const [removed, kept] = removeFirst ? added : [added[1], added[0]];
          if (smallHandle !== undefined) kept.id = smallHandle;
          const keptId = kept.id;
          if (withMemetic) {
            creature.memetic = {
              generation: 1,
              score: -0.5,
              biases: { [keptId]: 0.125 },
              weights: {},
            };
          }

          removeHiddenNeuron(creature, removed.index);

          assert(!creature.neurons.some((n) => n.uuid === removed.uuid));
          assertEquals(
            creature.neurons.find((n) => n.uuid === kept.uuid)?.id,
            keptId,
          );
          creature.validate();
        }
      }
    }
  } finally {
    resetHiddenNeuronIdCounterForTesting();
  }
});

/** A live creature whose hidden neuron holds a handle above the supplied range. */
function liveHighHandleCreature(change: number): Creature {
  const json = fixture(1_000_000);
  json.neurons[0].bias += change;
  for (const synapse of json.synapses) synapse.weight += change;
  const creature = Creature.fromJSON(json);
  creature.neurons[1].id = 2_000_000_000;
  return creature;
}

Deno.test("in-process reloads keep live handles outside the supplied ID range", async () => {
  await initWasmForTests();
  const source = liveHighHandleCreature(0);
  const handle = source.neurons[1].id;

  const exported = exportJSONWithRuntimeIds(source);
  assertEquals(Creature.fromJSON(exported).neurons[1].id, handle);

  const populated = source.exportJSON();
  populateRuntimeIdsFromCreature(source, populated);
  assertEquals(Creature.fromJSON(populated).neurons[1].id, handle);

  const target = new Creature(1, 1);
  target.loadFrom(source, false);
  assertEquals(target.neurons[1].id, handle);

  // The load-time bias clamp copies the record before it is read.
  source.neurons[1].bias = 1e300;
  assertEquals(
    Creature.fromJSON(exportJSONWithRuntimeIds(source)).neurons[1].id,
    handle,
  );

  // A parsed copy is supplied JSON again, whatever produced its text.
  const parsed = JSON.parse(JSON.stringify(exported));
  assert(Creature.fromJSON(parsed).neurons[1].id < 2_000_000_000);
});

Deno.test("fine tuning and restoring keep live handles and their memetic history", async () => {
  await initWasmForTests();
  const previous = liveHighHandleCreature(0);
  previous.score = -2;
  const fittest = liveHighHandleCreature(0.1);
  fittest.score = -1;
  const handle = fittest.neurons[1].id;

  const tuned = await fineTuneImprovementCooperatively(
    undefined,
    fittest,
    previous,
    false,
    3,
  );
  assert(tuned.length > 0);
  for (const candidate of tuned) {
    assertEquals(candidate.neurons[1].id, handle);
    assert(candidate.memetic);
    assert(handle in candidate.memetic.biases, "hidden bias history was lost");
  }

  fittest.memetic = {
    generation: 1,
    score: -2,
    biases: { [handle]: 0.125 },
    weights: {},
  };
  const restored = restoreSource(fittest);
  assert(restored);
  assertEquals(restored.neurons[1].id, handle);
  assertEquals(restored.neurons[1].bias, 0.125);
});
