/**
 * Benchmark: Prebuild inward synapse index after breeding (Issue #1097)
 *
 * This benchmark measures the performance improvement from proactively prebuilding
 * the inward synapse index after breeding.
 *
 * The optimisation:
 * - Previously: Lazy index building after 3 cache misses caused O(n) linear scans
 * - Now: Proactive prebuilding for large creatures (>= 1000 synapses) eliminates
 *   repeated linear scans during subsequent operations
 *
 * Run with:
 *   deno bench --allow-read --allow-write bench/PrebuildInwardIndex.ts
 */
import { Creature } from "@creature";
import { Offspring } from "@architecture/Offspring.ts";

// Create parent creatures for breeding benchmarks
const largeMum = new Creature(30, 10, {
  layers: [{ count: 100 }, { count: 80 }, { count: 50 }],
});
largeMum.validate();

const largeDad = new Creature(30, 10, {
  layers: [{ count: 90 }, { count: 70 }, { count: 60 }],
});
largeDad.validate();

console.log("=== Creature Sizes ===");
console.log(
  `Parent (mum): ${largeMum.neurons.length} neurons, ${largeMum.synapses.length} synapses`,
);
console.log(
  `Parent (dad): ${largeDad.neurons.length} neurons, ${largeDad.synapses.length} synapses`,
);

/**
 * Benchmark: Offspring.breed() with prebuild
 *
 * This measures the full breeding process including the prebuild optimisation.
 * The offspring will have its inward index prebuilt immediately after connecting
 * all synapses, which benefits subsequent validation and memetic updates.
 */
Deno.bench({
  name: "Offspring.breed() with prebuild (current)",
  group: "Breeding performance",
  baseline: true,
  fn() {
    const offspring = Offspring.breed(largeMum, largeDad);
    if (offspring) {
      // Simulate typical post-breeding operations that use inward connections
      offspring.validate();
      for (let i = 0; i < 5; i++) {
        const randomIndex = Math.floor(
          Math.random() * (offspring.neurons.length - offspring.input),
        ) + offspring.input;
        offspring.inwardConnections(randomIndex);
      }
    }
  },
});

/**
 * Benchmark: Breeding + multiple inward lookups
 *
 * This demonstrates the benefit when many inward lookups are performed
 * immediately after breeding (e.g., during validation or memetic updates).
 */
Deno.bench({
  name: "Breeding + 20 inward lookups",
  group: "Post-breeding operations",
  fn() {
    const offspring = Offspring.breed(largeMum, largeDad);
    if (offspring) {
      // Simulate many inward lookups that benefit from prebuild
      for (let i = 0; i < 20; i++) {
        const randomIndex = Math.floor(
          Math.random() * (offspring.neurons.length - offspring.input),
        ) + offspring.input;
        offspring.inwardConnections(randomIndex);
      }
    }
  },
});

/**
 * Benchmark: Load from JSON with prebuild
 *
 * This measures the performance of loading a large creature and immediately
 * performing inward lookups, which now benefits from the prebuild optimisation.
 */
Deno.bench({
  name: "Load from JSON + inward lookups",
  group: "Loading performance",
  fn() {
    const json = largeMum.exportJSON();
    const creature = Creature.fromJSON(json);

    // Simulate operations that use inward connections
    for (let i = 0; i < 10; i++) {
      const randomIndex = Math.floor(
        Math.random() * (creature.neurons.length - creature.input),
      ) + creature.input;
      creature.inwardConnections(randomIndex);
    }
  },
});

/**
 * Benchmark: Without prebuild (simulated baseline)
 *
 * This simulates the old behaviour by clearing the index after operations
 * and measuring the cost of lazy rebuilding.
 */
Deno.bench({
  name: "Load + clear cache + inward lookups (no prebuild simulation)",
  group: "Loading performance",
  fn() {
    const json = largeMum.exportJSON();
    const creature = Creature.fromJSON(json);

    // Simulate the old behaviour by clearing the prebuilt index
    creature.clearCache();

    // This will now use the lazy build (after 3 cache misses)
    for (let i = 0; i < 10; i++) {
      const randomIndex = Math.floor(
        Math.random() * (creature.neurons.length - creature.input),
      ) + creature.input;
      creature.inwardConnections(randomIndex);
    }
  },
});
