/**
 * Issue #4417: discovery's error recording runs in neat-core. How an error is
 * shared between parents is tested there; these tests cover the bridge.
 */
import { assertAlmostEquals, assertEquals, assertThrows } from "@std/assert";
import { Creature, type CreatureExport } from "../../mod.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { ErrorRecorder } from "@wasm/WasmErrorRecorder.ts";

const TRACE_ALL = {
  traceNeeded: () => true,
  propagateNeeded: () => true,
  updateNeeded: () => true,
};

/** input -> hidden (x2) -> output (x4), all IDENTITY, plus an unread output. */
function makeCreature(): Creature {
  const json: CreatureExport = {
    input: 1,
    output: 2,
    neurons: [
      { type: "hidden", uuid: "hidden-0", squash: "IDENTITY", bias: 1 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      { type: "output", uuid: "output-1", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 2 },
      { fromUUID: "hidden-0", toUUID: "output-0", weight: 4 },
      { fromUUID: "input-0", toUUID: "output-1", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);
  creature.validate();
  return creature;
}

function activate(creature: Creature, input: number) {
  creature.activateAndTrace(new Float32Array([input]), false, TRACE_ALL);
}

Deno.test("ErrorRecorder: names each neuron with its activation, value and error", () => {
  const creature = makeCreature();
  const recorder = new ErrorRecorder(creature);
  try {
    activate(creature, 1); // hidden 3, output-0 12, output-1 1
    const records = recorder.record(new Float32Array([14, 1]));

    const [hidden, output, unchanged] = creature.neurons
      .filter((n) => n.type !== "input")
      .map((n) => records.get(n.id)!);
    assertEquals(output, { activation: 12, value: 12, errors: [2] });
    assertEquals(hidden.activation, 3);
    assertAlmostEquals(hidden.value!, 3, 1e-6);
    assertAlmostEquals(hidden.errors[0], 0.5, 1e-6); // 2 / weight 4
    assertEquals(unchanged.errors, [0]);
  } finally {
    recorder.free();
  }
});

Deno.test("ErrorRecorder: one recorder reused over samples matches one per sample", () => {
  const creature = makeCreature();
  const reused = new ErrorRecorder(creature);
  try {
    for (const input of [1, -0.5, 0, 3]) {
      activate(creature, input);
      const expected = new Float32Array([input + 1, -input]);
      assertEquals(reused.record(expected), creature.record(expected));
    }
  } finally {
    reused.free();
  }
});

Deno.test("ErrorRecorder: a sample with the wrong number of targets is refused", () => {
  const creature = makeCreature();
  const recorder = new ErrorRecorder(creature);
  try {
    activate(creature, 1);
    const error = assertThrows(
      () => recorder.record(new Float32Array([1])),
      TopologyError,
    );
    assertEquals(error.reason, "INVALID_STATE");
  } finally {
    recorder.free();
  }
});
