/**
 * Files older than UUIDs have neurons without a name, which are called after
 * their place. Two unrelated creatures can so share `legacy-neuron-at-4`
 * (Issues #4454, #4479).
 */
import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { initWasmForTests } from "../_initWasm.ts";
import { breed } from "./CrossoverCorpus.ts";

/** Four inputs, one hidden neuron called `name`, and two outputs that hear it. */
function parent(name: string, input: number, bias: number): CreatureExport {
  const outputs = ["output-0", "output-1"];
  return {
    input: 4,
    output: 2,
    forwardOnly: true,
    neurons: [
      { type: "hidden", uuid: name, squash: "TANH", bias },
      ...outputs.map((uuid) => ({
        type: "output" as const,
        uuid,
        squash: "TANH",
        bias,
      })),
    ],
    synapses: [
      { fromUUID: `input-${input}`, toUUID: name, weight: bias },
      ...outputs.map((toUUID) => ({ fromUUID: name, toUUID, weight: bias })),
    ],
  };
}

/** The hidden neurons of a child with one output from each parent. */
function hiddenOfChild(name: string) {
  // Half or more takes the father's: his hidden neuron and his first output.
  const draws = [0.75, 0.75, 0.25];
  const child = breed({
    name,
    notes: "",
    mother: parent(name, 0, 1),
    father: parent(name, 3, 2),
    options: { geneticCompatibilityThreshold: 0 },
    draws,
    uuids: ["new"],
    expected: null,
  }, { draw: () => draws.shift() ?? 0.25, uuid: () => "new" });
  assert(child, "expected a child");
  return child.neurons
    .filter(({ type }) => type === "hidden")
    .map(({ uuid, bias }) => ({ uuid, bias }));
}

Deno.test("a UUID that both parents have is one neuron", async () => {
  await initWasmForTests();
  const shared = "7f3f5a54-0f1c-4a7c-9d63-6a0a4a1f7a11";
  assertEquals(hiddenOfChild(shared), [{ uuid: shared, bias: 2 }]);
});

Deno.test("a placeholder name that both parents have is two neurons", async () => {
  await initWasmForTests();
  const hidden = hiddenOfChild("legacy-neuron-at-4");
  assertEquals(hidden.map(({ bias }) => bias).sort(), [1, 2]);
  assertEquals(new Set(hidden.map(({ uuid }) => uuid)).size, 2);
});
