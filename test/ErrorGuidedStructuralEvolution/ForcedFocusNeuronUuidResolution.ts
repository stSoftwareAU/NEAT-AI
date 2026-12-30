import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import {
  buildWireToRuntimeIdMap,
  focusNeuronUuids,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryWireIdentity.ts";

/**
 * Issue #3172 — `discoveryFocusNeuronUUIDs` takes UUIDs (what cross-process
 * callers have) as well as the ids that neurons have in this process.
 */

const creature = Creature.fromJSON({
  neurons: [
    { type: "hidden", uuid: "hidden-0", squash: "IDENTITY", bias: 0 },
    { type: "hidden", uuid: "hidden-1", squash: "TANH", bias: 0 },
    { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
  ],
  synapses: [
    { fromUUID: "input-0", toUUID: "hidden-0", weight: 1 },
    { fromUUID: "input-1", toUUID: "hidden-1", weight: 0.5 },
    { fromUUID: "input-2", toUUID: "output-0", weight: 0.3 },
    { fromUUID: "hidden-0", toUUID: "output-0", weight: 1 },
    { fromUUID: "hidden-1", toUUID: "output-0", weight: 1 },
  ],
  input: 3,
  output: 1,
});

/** The id that `hidden-1` has in this process. */
function hiddenId(): number {
  const id = buildWireToRuntimeIdMap(creature).get("hidden-1");
  assert(id !== undefined);
  return id;
}

Deno.test("focusNeuronUuids keeps UUIDs, in the order that they were given", () => {
  const uuids = ["output-0", "hidden-1", "input-2", "hidden-0"];
  assertEquals(focusNeuronUuids(creature, uuids), uuids);
});

Deno.test("focusNeuronUuids finds the UUID of an id, also of one as text", () => {
  const id = hiddenId();
  assertEquals(focusNeuronUuids(creature, [id, String(id), 2]), [
    "hidden-1",
    "hidden-1",
    "input-2",
  ]);
});

Deno.test("focusNeuronUuids passes on what it does not know, for the search to report", () => {
  assertEquals(
    focusNeuronUuids(creature, ["hidden-1", "not-a-real-neuron", 987_654]),
    ["hidden-1", "not-a-real-neuron", "987654"],
  );
});

Deno.test("focusNeuronUuids leaves out blanks", () => {
  assertEquals(focusNeuronUuids(creature, ["", "  ", " hidden-0 "]), [
    "hidden-0",
  ]);
});
