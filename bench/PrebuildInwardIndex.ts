/**
 * Benchmark: Prebuild inward synapse index after loading (Issue #1097)
 *
 * This benchmark measures the performance improvement from proactively prebuilding
 * the inward synapse index of a creature that was just loaded.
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

const large = new Creature(30, 10, {
  layers: [{ count: 100 }, { count: 80 }, { count: 50 }],
});
large.validate();

console.log(
  `Creature: ${large.neurons.length} neurons, ${large.synapses.length} synapses`,
);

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
    const json = large.exportJSON();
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
    const json = large.exportJSON();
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
