/** The bridge to core's `restore_memetic` and `memetic_history` fails loud (Issue #4490). */
import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { WasmError } from "@errors/WasmError.ts";
import { initWasmActivation } from "@wasm/mod.ts";
import { coreMemeticHistory, coreRestoreMemetic } from "@wasm/WasmMemetic.ts";
import type { MemeticFns } from "@wasm/WasmModuleLoader.ts";

await initWasmActivation();

const record = {
  generation: 1,
  score: -0.5,
  biases: { h: 0.5 },
  weights: [{ fromUUID: "input-0", toUUID: "h", weight: 0.25 }],
};

function creature(uuid = "h"): CreatureExport {
  return {
    input: 1,
    output: 1,
    neurons: [
      { type: "hidden", uuid, squash: "TANH", bias: 1 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "h", weight: 1 },
      { fromUUID: "h", toUUID: "output-0", weight: 1 },
    ],
  } as CreatureExport;
}

const calls: [string, (core: MemeticFns | null, cause?: Error) => unknown][] = [
  [
    "restore_memetic",
    (core, cause) =>
      coreRestoreMemetic({ creature: creature(), record }, core, cause),
  ],
  ["memetic_history", (core, cause) => coreMemeticHistory(record, core, cause)],
];

for (const [name, call] of calls) {
  Deno.test(`${name}: a missing bundle is an error, not a guess`, () => {
    const cause = new Error("no such file");
    const error = assertThrows(
      () => call(null, cause),
      WasmError,
      "./build.sh",
    );
    assertEquals(error.reason, "MODULE_NOT_LOADED");
    assertEquals(error.cause, cause);
  });

  Deno.test(`${name}: an answer in another shape is an error`, () => {
    const answers = [
      "{}",
      "null",
      "not JSON",
      name === "restore_memetic"
        ? '{"ok":true,"creature":7}'
        : '{"ok":true,"biases":{},"weights":7,"ancestry":[]}',
    ];
    for (const answer of answers) {
      const error = assertThrows(
        () => call({ [name]: () => answer } as unknown as MemeticFns),
        WasmError,
        undefined,
        answer,
      );
      assertEquals(error.reason, "INVALID_REQUEST", answer);
    }
  });
}

Deno.test("restore_memetic: a creature core cannot read is refused", () => {
  const error = assertThrows(
    () => coreRestoreMemetic({ creature: creature("other"), record }),
    WasmError,
  );
  assertStringIncludes(error.message, "TO is undefined");
});

Deno.test("restore_memetic: a neuron that is not there is no creature", () => {
  const lost = { ...record, biases: { gone: 1 } };
  assertEquals(
    coreRestoreMemetic({ creature: creature(), record: lost }),
    undefined,
  );
});
