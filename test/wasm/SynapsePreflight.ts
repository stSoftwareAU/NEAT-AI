import { assertEquals, assertThrows } from "@std/assert";
import { WasmError } from "@errors/WasmError.ts";
import { hasDuplicateSynapsesIndexed } from "@wasm/WasmSynapsePreflight.ts";

import { initWasmActivation } from "@wasm/WasmModuleLoader.ts";

await initWasmActivation();

Deno.test("duplicate preflight preserves ordinary and IF role keys", () => {
  const from = new Uint32Array([0, 0]);
  const to = new Uint32Array([2, 2]);
  const roles = new Uint8Array([2, 3]);
  assertEquals(
    hasDuplicateSynapsesIndexed(from, to, roles, new Uint32Array()),
    true,
  );
  assertEquals(
    hasDuplicateSynapsesIndexed(from, to, roles, new Uint32Array([2])),
    false,
  );
  assertEquals(
    hasDuplicateSynapsesIndexed(
      from,
      to,
      new Uint8Array([3, 3]),
      new Uint32Array([2]),
    ),
    true,
  );
});

Deno.test("duplicate preflight fails loud for absent export or malformed arrays", () => {
  assertThrows(
    () =>
      hasDuplicateSynapsesIndexed(
        new Uint32Array(),
        new Uint32Array(),
        new Uint8Array(),
        new Uint32Array(),
        null,
      ),
    WasmError,
  );
  assertThrows(
    () =>
      hasDuplicateSynapsesIndexed(
        new Uint32Array([0]),
        new Uint32Array(),
        new Uint8Array(),
        new Uint32Array(),
      ),
    WasmError,
  );
});
