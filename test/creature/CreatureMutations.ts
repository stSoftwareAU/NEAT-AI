import { assert, assertEquals } from "@std/assert";
import { addTag, getTag } from "@stsoftware/tags/mod";
import { Creature } from "@creature";
import { Offspring } from "@architecture/Offspring.ts";
import { mutate } from "../mutate/_turns.ts";

function testEquality(original: Creature, copied: Creature) {
  for (let j = 0; j < 50; j++) {
    const input = [];
    let a;
    for (a = 0; a < original.input; a++) {
      input.push(Math.random());
    }

    const ORout = original.activateAndTrace(new Float32Array(input), false);
    const COout = copied.activateAndTrace(new Float32Array(input), false);

    assertEquals(
      ORout,
      COout,
      copied instanceof Creature
        ? "Original and JSON copied creatures are not the same!"
        : "Original and standalone creatures are not the same!",
    );
  }
}

Deno.test("gender-tag", () => {
  const mum = new Creature(2, 2);
  const dad = new Creature(2, 2);

  addTag(mum.neurons[3], "gender", "male");

  addTag(dad.neurons[3], "gender", "female");

  // Crossover
  const child = Offspring.breed(mum, dad);

  if (child) {
    const gender = getTag(child.neurons[3], "gender");

    assert(gender === "male" || gender === "female", "No gender: " + gender);
  }
});

Deno.test("Feed-forward", () => {
  const creature1 = new Creature(2, 2);
  const creature2 = new Creature(2, 2);
  // mutate it a couple of times
  let i;
  for (i = 0; i < 100; i++) {
    mutate(creature1, "ADD_NODE");
    mutate(creature2, "ADD_NODE");
  }
  for (i = 0; i < 400; i++) {
    mutate(creature1, "ADD_CONN");
    mutate(creature2, "ADD_NODE");
  }

  // Crossover
  const child = Offspring.breed(creature1, creature2);

  if (child) {
    child.validate();
    // Check if the creature is feed-forward correctly
    for (i = 0; i < child.synapses.length; i++) {
      const from = child.synapses[i].from;
      const to = child.synapses[i].to;

      // Exception will be made for memory connections soon
      assert(from <= to, "creature is not feeding forward correctly");
    }
  }
});

Deno.test("from/toJSON equivalency", () => {
  let original, copy;
  original = new Creature(
    Math.floor(Math.random() * 5 + 1),
    Math.floor(Math.random() * 5 + 1),
    {
      layers: [
        { count: Math.floor(Math.random() * 5 + 1) },
      ],
    },
  );

  copy = Creature.fromJSON(original.exportJSON());
  testEquality(original, copy);

  original = new Creature(
    Math.floor(Math.random() * 5 + 1),
    Math.floor(Math.random() * 5 + 1),
  );
  copy = Creature.fromJSON(original.exportJSON());
  testEquality(original, copy);

  original = new Creature(
    Math.floor(Math.random() * 5 + 1),
    Math.floor(Math.random() * 5 + 1),
    {
      layers: [
        { count: Math.floor(Math.random() * 10 + 1) },
      ],
    },
  );

  copy = Creature.fromJSON(original.exportJSON());
  testEquality(original, copy);
});
