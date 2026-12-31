import { assertEquals } from "@std/assert";
import { Creature } from "@creature";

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
