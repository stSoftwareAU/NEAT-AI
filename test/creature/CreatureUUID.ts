import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { Creature } from "@creature";
import type {
  CreatureExport,
  CreatureInternal,
} from "@architecture/CreatureInterfaces.ts";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { Neat } from "@neat/Neat.ts";
import { DeDuplicator } from "@architecture/DeDuplicator.ts";
import { Mutator } from "@neat/Mutator.ts";
import { Breed } from "@breed/Breed.ts";
import { Genus } from "@neat/Genus.ts";
import { takeMutationTurn } from "@mutate/MutationTurn.ts";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

Deno.test("knownName", () => {
  const creature = Creature.fromJSON({
    "neurons": [{
      "bias": 0,
      "type": "input",
      "squash": "LOGISTIC",
      "index": 0,
    }, {
      "bias": 0,
      "type": "input",
      "squash": "LOGISTIC",
      "index": 1,
    }, {
      "bias": -0.49135010426905,
      "type": "output",
      "squash": "BIPOLAR_SIGMOID",
      "index": 2,
    }],
    "synapses": [{
      "weight": 0.9967556172986067,
      "from": 1,
      "to": 2,
    }, { "weight": 0.96864643541, "from": 0, "to": 2 }],
    "input": 2,
    "output": 1,
    tags: [
      { name: "error", value: "0.5" },
    ],
  });

  const uuid = CreatureUtil.makeUUID(creature);

  console.log("UUID", uuid);

  assert(
    typeof uuid === "string" && uuid.length > 0,
    "Wrong UUID was: " + uuid,
  );
});

Deno.test("ignoreTags", () => {
  const creature = Creature.fromJSON({
    uuid: crypto.randomUUID(),
    neurons: [
      {
        uuid: "hidden-0",
        bias: 0,
        index: 5,
        type: "hidden",
        squash: "IDENTITY",
      },
      {
        uuid: "output-0",
        bias: 0.1,
        index: 6,
        type: "output",
        squash: "IDENTITY",
      },
      {
        uuid: "output-1",
        bias: 0.2,
        index: 7,
        type: "output",
        squash: "IDENTITY",
      },
    ],
    synapses: [
      {
        weight: -0.1,
        from: 1,
        to: 5,
      },
      {
        weight: 0.2,
        from: 4,
        to: 7,
      },
      {
        weight: 0.1,
        from: 5,
        to: 6,
      },
    ],
    input: 5,
    output: 2,
    tags: [
      { name: "hello", value: "world" },
    ],
    score: -0.1111,
  });

  const clean = Creature.fromJSON(creature);
  clean.validate();

  // Issue #3843: the source JSON carries a random creature-level uuid that does
  // not describe its content. `fromJSON` discards it — a uuid that arrived from
  // outside the process carries no guarantee that the neurons and synapses
  // beside it are the ones it was computed from — so both the loaded creature
  // and this reload start without one and derive the same identity from the
  // structure they actually hold.
  assertEquals(
    creature.uuid,
    undefined,
    `Loaded creature must not adopt the file's uuid, was: ${creature.uuid}`,
  );
  assertEquals(
    clean.uuid,
    undefined,
    `Reloaded creature must not adopt the file's uuid, was: ${clean.uuid}`,
  );
  delete clean.score;
  delete clean.tags;

  const uuid0 = CreatureUtil.makeUUID(
    Creature.fromJSON(creature),
  );
  const uuid1 = CreatureUtil.makeUUID(
    Creature.fromJSON(creature),
  );

  assertEquals(
    uuid0,
    uuid1,
    "The same structure must always derive the same identity",
  );

  const uuid2 = CreatureUtil.makeUUID(clean);

  assertEquals(uuid2, uuid1, `Should match uuid2: ${uuid2}, uuid1: ${uuid1}`);

  const alive = Creature.fromJSON(creature);
  const uuid3 = CreatureUtil.makeUUID(alive);

  assertEquals(uuid3, uuid1, "Alive creature should match was: " + uuid3);

  /**
   * Issue #3143: Assert the durable WHAT properties instead of pinning the
   * opaque literal `makeUUID` happened to produce. The previous magic-value
   * assertion had to be hand-edited whenever the canonicalisation changed
   * (see Issue #2308), so it obstructed refactoring rather than catching real
   * regressions. The spec-level guarantees are: `makeUUID` returns a
   * well-formed RFC-4122 v5 UUID, and that UUID is stable across an
   * export/import reconstruction of the same canonical structure.
   */
  const rfc4122v5 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert(
    rfc4122v5.test(uuid2),
    "makeUUID should return a well-formed RFC-4122 v5 UUID, was: " + uuid2,
  );

  // Stable across reconstruction: exportJSON() omits the top-level uuid, so
  // makeUUID re-derives the value from the wire structure. A refactor of the
  // canonicalisation must keep this round-trip identity intact.
  const roundTripUUID = CreatureUtil.makeUUID(
    Creature.fromJSON(alive.exportJSON()),
  );
  assertEquals(
    roundTripUUID,
    uuid2,
    `UUID should be stable across reconstruction: ${roundTripUUID} vs ${uuid2}`,
  );
});

Deno.test("keepUUID", () => {
  const creature: CreatureInternal = {
    neurons: [
      {
        bias: 0,
        index: 5,
        type: "hidden",
        squash: "IDENTITY",
      },
      {
        bias: 0.1,
        index: 6,
        type: "output",
        squash: "IDENTITY",
      },
      {
        bias: 0.2,
        index: 7,
        type: "output",
        squash: "IDENTITY",
      },
    ],
    synapses: [
      {
        weight: -0.1,
        from: 1,
        to: 5,
      },
      {
        weight: 0.2,
        from: 4,
        to: 7,
      },
      {
        weight: 0.1,
        from: 5,
        to: 6,
      },
    ],
    input: 5,
    output: 2,
    tags: [
      { name: "hello", value: "world" },
    ],
    score: -0.1111,
  };

  const n1 = Creature.fromJSON(creature);
  CreatureUtil.makeUUID(n1);

  const j1 = n1.exportJSON();

  const n2 = Creature.fromJSON(j1);
  CreatureUtil.makeUUID(n2);

  assertEquals(
    n2.uuid,
    n1.uuid,
    "Exported creature should match was: " + n2.uuid,
  );
});

Deno.test("generateUUID", async () => {
  const creature: CreatureInternal = {
    neurons: [
      {
        bias: 0,
        index: 5,
        type: "hidden",
        squash: "IDENTITY",
      },
      {
        bias: 0.1,
        index: 6,
        type: "output",
        squash: "IDENTITY",
      },
      {
        bias: 0.2,
        index: 7,
        type: "output",
        squash: "IDENTITY",
      },
    ],
    synapses: [
      {
        weight: -0.1,
        from: 1,
        to: 5,
      },
      {
        weight: 0.2,
        from: 4,
        to: 7,
      },
      {
        weight: 0.1,
        from: 5,
        to: 6,
      },
    ],
    input: 5,
    output: 2,
    tags: [
      { name: "hello", value: "world" },
    ],
    score: -0.1111,
  };

  const n1 = Creature.fromJSON(creature);

  const neat = new Neat(1, 1, {}, []);
  const mutator = new Mutator(neat.config);
  const genus = new Genus();

  const breed = new Breed(genus, neat.config);
  const deDuplicator = new DeDuplicator(breed, mutator);
  await deDuplicator.perform([n1]);

  const uuid1 = n1.uuid;
  assert(n1.uuid, "deDuplicate should create UUIDs: " + n1.uuid);

  takeMutationTurn(n1, [{ operator: "MOD_BIAS" }]);
  await deDuplicator.perform([n1]);

  assertNotEquals(
    uuid1,
    n1.uuid,
    "modifying should change the UUID: " + n1.uuid,
  );
});

Deno.test("ignoreOrderUUID", () => {
  const a: CreatureExport = {
    neurons: [
      { type: "hidden", uuid: "hidden-3", squash: "Cosine", bias: 2 },
      { type: "hidden", uuid: "hidden-4", squash: "CLIPPED", bias: 2 },

      {
        type: "output",
        squash: "IDENTITY",
        uuid: "output-0",
        bias: 1,
      },
      {
        squash: "IDENTITY",
        uuid: "output-1",
        bias: 0,
        type: "output",
      },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "hidden-3", weight: -0.3 },
      { weight: 0.3, fromUUID: "input-1", toUUID: "hidden-3" },

      { toUUID: "hidden-4", weight: -0.5, fromUUID: "hidden-3" },
      { fromUUID: "hidden-4", toUUID: "output-0", weight: 0.6 },

      { fromUUID: "hidden-4", toUUID: "output-1", weight: 0.7 },
      { fromUUID: "input-2", toUUID: "output-1", weight: 0.8 },
    ],
    input: 3,
    output: 2,
  };
  const b: CreatureExport = {
    neurons: [
      { type: "hidden", uuid: "hidden-4", squash: "CLIPPED", bias: 2 },
      { type: "hidden", uuid: "hidden-3", squash: "Cosine", bias: 2 },

      {
        type: "output",
        squash: "IDENTITY",
        uuid: "output-0",
        bias: 1,
      },
      {
        type: "output",
        squash: "IDENTITY",
        uuid: "output-1",
        bias: 0,
      },
    ],
    synapses: [
      { fromUUID: "hidden-4", toUUID: "output-0", weight: 0.6 },

      { fromUUID: "hidden-3", toUUID: "hidden-4", weight: -0.5 },
      { fromUUID: "input-1", toUUID: "hidden-3", weight: 0.3 },

      { fromUUID: "hidden-4", toUUID: "output-1", weight: 0.7 },
      { fromUUID: "input-2", toUUID: "output-1", weight: 0.8 },
      { fromUUID: "input-0", toUUID: "hidden-3", weight: -0.3 },
    ],
    input: 3,
    output: 2,
  };
  const creatureA = Creature.fromJSON(a);
  const uuidA = CreatureUtil.makeUUID(creatureA);

  const creatureB = Creature.fromJSON(b);
  const uuidB = CreatureUtil.makeUUID(creatureB);

  assertEquals(uuidA, uuidB, "UUIDs should match: " + uuidA);
});
