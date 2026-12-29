/** The bridge to core's `breed` fails loud (Issue #4479). */
import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { WasmError } from "@errors/WasmError.ts";
import { coreBreed, type NumberedCreature } from "@wasm/WasmBreed.ts";
import type { BreedFn } from "@wasm/WasmModuleLoader.ts";
import { initWasmActivation } from "@wasm/mod.ts";

await initWasmActivation();

/** One input, one hidden neuron and one output, in a chain. */
function parent(hidden: string): NumberedCreature {
  return {
    creature: {
      input: 1,
      output: 1,
      neurons: [
        { type: "hidden", uuid: hidden, squash: "TANH", bias: 0.5 },
        { type: "output", uuid: "output-0", squash: "TANH", bias: 0.25 },
      ],
      synapses: [],
    },
    synapses: new Float64Array([0, 1, 1, 0, 1, 2, 1, 0]),
  };
}

const request = { mother: parent("m"), father: parent("f"), options: {} };
const draw = () => 0.75;
const uuid = () => "new";

Deno.test("breed: a missing bundle is an error, not a guess", () => {
  const cause = new Error("no such file");
  const error = assertThrows(
    () => coreBreed(request, draw, uuid, null, cause),
    WasmError,
    "./build.sh",
  );
  assertEquals(error.reason, "MODULE_NOT_LOADED");
  assertEquals(error.cause, cause);
});

Deno.test("breed: an answer that is not a child is an error", () => {
  const answers = ["{}", "null", '{"ok":true,"creature":7}', "not JSON"];
  for (const json of answers) {
    const answer = { json, synapses: () => new Float64Array() };
    const breed = (() => answer) as unknown as BreedFn;
    const error = assertThrows(
      () => coreBreed(request, draw, uuid, breed),
      WasmError,
      undefined,
      json,
    );
    assertEquals(error.reason, "INVALID_REQUEST", json);
  }
});

Deno.test("breed: a parent core cannot read is an error", () => {
  const mother = { ...parent("m"), synapses: new Float64Array([0, 9, 1, 0]) };
  const error = assertThrows(
    () => coreBreed({ ...request, mother }, draw, uuid),
    WasmError,
  );
  assertStringIncludes(error.message, "not a numbered synapse");
  assertEquals(error.reason, "INVALID_REQUEST");
});

Deno.test("breed: an error in the random source is a refusal", () => {
  const broken = () => {
    throw new RangeError("out of draws");
  };
  const answer = coreBreed(request, broken, uuid);
  assert(!answer.ok);
  assertEquals(answer.message, "out of draws");
});
