/** A number that JSON cannot carry never reaches the Rust compactor (Issue #4217). */
import { assertStringIncludes, assertThrows } from "@std/assert";
import { Creature } from "@creature";
import { WasmError } from "@errors/WasmError.ts";
import { coreCompactCreature } from "@wasm/WasmCompactCreature.ts";
import "@wasm/WasmAutoInit.ts";

function fixture(): Creature {
  return Creature.fromJSON({
    input: 1,
    output: 1,
    forwardOnly: true,
    neurons: [
      { uuid: "hidden-0", type: "hidden", squash: "TANH", bias: 0.3 },
      { uuid: "hidden-1", type: "hidden", squash: "TANH", bias: 0.2 },
      { uuid: "output-0", type: "output", squash: "LOGISTIC", bias: 0.1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-0", weight: 0.5 },
      { fromUUID: "hidden-0", toUUID: "hidden-1", weight: 0.8 },
      { fromUUID: "hidden-1", toUUID: "output-0", weight: 0.9 },
    ],
  });
}

Deno.test("rewrite transport names the path of a nonfinite graph number", () => {
  const creature = fixture();
  const exported = creature.exportJSON();
  exported.neurons[0].bias = NaN;
  try {
    const error = assertThrows(
      () => coreCompactCreature({ creature: exported, mode: "safe" }),
      WasmError,
    );
    assertStringIncludes(error.message, "$.creature.neurons[0].bias");
    assertStringIncludes(error.message, "NaN");
  } finally {
    creature.dispose();
  }
});
