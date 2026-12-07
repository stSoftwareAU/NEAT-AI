import { assert, assertEquals } from "@std/assert";
import {
  createSeededRng,
  generateProductionCreature,
} from "./ProductionScaleCreature.ts";

Deno.test("production fixture preserves every IF role when sources coincide", () => {
  const fixture = generateProductionCreature(1, 1, () => 0);
  const gate = fixture.neurons.find((neuron) => neuron.squash === "IF");
  assert(gate);
  const inward = fixture.synapses.filter((synapse) =>
    synapse.toUUID === gate.uuid
  );
  assertEquals(new Set(inward.map((synapse) => synapse.fromUUID)).size, 1);
  for (const role of ["condition", "positive", "negative"]) {
    assertEquals(inward.filter((synapse) => synapse.type === role).length, 1);
  }
});

Deno.test("score gate production fixture includes every required IF role", () => {
  const fixture = generateProductionCreature(2461, 2, createSeededRng(3396), {
    scale: "grq-3397",
  });
  const gates = fixture.neurons.filter((neuron) => neuron.squash === "IF");
  assert(gates.length > 0);
  for (const gate of gates) {
    const roles = new Set(
      fixture.synapses.filter((synapse) => synapse.toUUID === gate.uuid).map((
        synapse,
      ) => synapse.type),
    );
    for (const role of ["condition", "positive", "negative"] as const) {
      assert(roles.has(role), `${gate.uuid} is missing ${role}`);
    }
  }
});
