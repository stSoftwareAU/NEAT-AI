import { assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { applyTargetedRepair } from "@repair/TargetedRepair.ts";
import { initWasmForTests } from "../_initWasm.ts";

/**
 * A hidden neuron nothing writes to is rewritten as the constant it already
 * is: `squash(bias)`. That constant must stay inside the squash's declared
 * range, as the removed TypeScript squash kept it. Softplus(200) is 200 in the
 * WASM kernel, above Softplus's declared high of 100, so the repair must store
 * 100 (Issue #4295).
 */
Deno.test("applyTargetedRepair: a Softplus neuron with bias 200 becomes constant 100", async () => {
  await initWasmForTests();

  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "hidden", uuid: "softplus-h", squash: "Softplus", bias: 200 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: 1 },
      { fromUUID: "softplus-h", toUUID: "output-0", weight: 1 },
    ],
  };
  const creature = Creature.fromJSON(json);
  const indx = creature.neurons.findIndex((n) => n.uuid === "softplus-h");

  const action = applyTargetedRepair(
    creature,
    new ValidationError("no inward", "NO_INWARD_CONNECTIONS", indx),
  );

  assertEquals(action?.rule, "NO_INWARD_CONNECTIONS");
  const converted = creature.neurons.find((n) => n.uuid === "softplus-h");
  assertEquals(converted?.type, "constant");
  assertEquals(converted?.bias, 100);
});
