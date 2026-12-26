import { assertEquals, assertThrows } from "@std/assert";
import "@wasm/WasmAutoInit.ts";
import { foldTracedConstantsIndexed } from "@wasm/WasmTracedConstantsIndexed.ts";
import { WasmError } from "@errors/WasmError.ts";
import { foldTracedConstants } from "@wasm/WasmCompactCreature.ts";

Deno.test("indexed traced constants share the UUID engine's fold and report", () => {
  const indexed = foldTracedConstantsIndexed({
    input: 1,
    output: 1,
    biases: new Float64Array([0, 0.25, -0.5]),
    squashes: new Uint8Array([0, 7, 0]),
    from: new Uint32Array([0, 1, 0]),
    to: new Uint32Array([1, 2, 2]),
    weights: new Float64Array([2, 3, 4]),
    indices: new Uint32Array([1]),
    values: new Float64Array([0.75]),
  });
  const uuid = foldTracedConstants({
    input: 1,
    output: 1,
    neurons: [
      { uuid: "hidden", type: "hidden", squash: "TANH", bias: 0.25 },
      { uuid: "output-0", type: "output", squash: "IDENTITY", bias: -0.5 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden", weight: 2 },
      { fromUUID: "hidden", toUUID: "output-0", weight: 3 },
      { fromUUID: "input-0", toUUID: "output-0", weight: 4 },
    ],
  }, [{ uuid: "hidden", constantOutput: 0.75 }]);
  assertEquals(indexed.neurons, [
    { index: 0, bias: 0 },
    { index: 2, bias: 1.75 },
  ]);
  assertEquals(indexed.synapseTriples, new Float64Array([2, 0, 1]));
  assertEquals(indexed.records, [{
    index: 1,
    constantOutput: 0.75,
    biasFoldTargets: [2],
  }]);
  assertEquals(uuid.creature.neurons[0].bias, indexed.neurons[1].bias);
  assertEquals(
    uuid.records[0].constantOutput,
    indexed.records[0].constantOutput,
  );
  assertEquals(uuid.records[0].biasFoldTargets, ["output-0"]);
});

Deno.test("indexed traced constants reject fractional dimensions before WASM coercion", () => {
  assertThrows(
    () =>
      foldTracedConstantsIndexed({
        input: 1.5,
        output: 1,
        biases: new Float64Array(),
        squashes: new Uint8Array(),
        from: new Uint32Array(),
        to: new Uint32Array(),
        weights: new Float64Array(),
        indices: new Uint32Array(),
        values: new Float64Array(),
      }),
    Error,
    "uint32 integers",
  );
});

Deno.test("indexed traced constants report core refusals as typed bridge errors", () => {
  assertThrows(() =>
    foldTracedConstantsIndexed({
      input: 1,
      output: 1,
      biases: new Float64Array([0, 0]),
      squashes: new Uint8Array([0, 0]),
      from: new Uint32Array([0]),
      to: new Uint32Array([1]),
      weights: new Float64Array([1]),
      indices: new Uint32Array([0]),
      values: new Float64Array([0]),
    }), WasmError);
});
