/**
 * Neuron UUIDs follow the seeded RNG (Issue #4261).
 *
 * Neuron UUIDs feed the creature content hash, which breeding compares, so a
 * seeded run must mint the same identities every time.
 */

import { assertEquals, assertNotEquals } from "@std/assert";
import { Creature } from "@creature";
import { Neuron } from "@architecture/Neuron.ts";
import { createNeatConfig } from "@config/NeatConfig.ts";
import {
  createSeededRng,
  createUnseededRng,
  getRandomNumberGenerator,
  resetGlobalRandomNumberGeneratorForTesting,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";

const V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function hiddenUuids(
  count: number,
  creature: Creature = new Creature(2, 1),
): string[] {
  const uuids: string[] = [];
  for (let i = 0; i < count; i++) {
    const neuron = new Neuron(100 + i, "hidden", 0, creature, "IDENTITY");
    uuids.push(neuron.uuid as string);
  }
  return uuids;
}

function seededUuids(seed: number, count: number): string[] {
  setRandomNumberGenerator(createSeededRng(seed));
  return hiddenUuids(count);
}

Deno.test("same seed gives the same neuron UUIDs", () => {
  try {
    const first = seededUuids(4242, 5);
    const second = seededUuids(4242, 5);
    assertEquals(first, second);
    for (const uuid of first) assertEquals(V4.test(uuid), true, uuid);
    assertEquals(new Set(first).size, first.length);
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});

Deno.test("a different seed gives different UUIDs", () => {
  try {
    const a = seededUuids(4242, 5);
    const b = seededUuids(4243, 5);
    assertNotEquals(a, b);
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});

Deno.test("seeding does not shift the main random stream", () => {
  try {
    const creature = new Creature(2, 1);
    setRandomNumberGenerator(createSeededRng(7));
    hiddenUuids(6, creature);
    const rng = getRandomNumberGenerator();
    const drawn = Array.from({ length: 5 }, () => rng.random());

    const fresh = createSeededRng(7);
    const expected = Array.from({ length: 5 }, () => fresh.random());
    assertEquals(drawn, expected);
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});

Deno.test("an unseeded RNG still gives distinct random UUIDs", () => {
  try {
    setRandomNumberGenerator(createUnseededRng());
    const [a, b] = hiddenUuids(2);
    assertNotEquals(a, b);
    assertEquals(V4.test(a), true);
    assertEquals(V4.test(b), true);
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});

Deno.test("re-applying the run config carries on the UUID stream", () => {
  try {
    const creature = new Creature(2, 1);
    const config = createNeatConfig({ seed: 4242 });
    const before = hiddenUuids(5, creature);
    // A mid-run createNeatConfig(config), as DiscoveryReplayQueue.scheduleReplay
    // does each generation, re-installs the same generator.
    createNeatConfig(config);
    const after = hiddenUuids(5, creature);
    const all = [...before, ...after];
    assertEquals(new Set(all).size, all.length);
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});

Deno.test("restoring a previous generator carries on its UUID stream", () => {
  try {
    const creature = new Creature(2, 1);
    const main = createSeededRng(4242);
    setRandomNumberGenerator(main);
    const before = hiddenUuids(3, creature);
    setRandomNumberGenerator(createSeededRng(99));
    hiddenUuids(3, creature);
    setRandomNumberGenerator(main);
    const after = hiddenUuids(3, creature);
    const all = [...before, ...after];
    assertEquals(new Set(all).size, all.length);
  } finally {
    resetGlobalRandomNumberGeneratorForTesting();
  }
});
