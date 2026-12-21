import { assertEquals, assertNotEquals } from "@std/assert";
import { Creature } from "@creature";
import {
  calculate,
  updateScoreForBiasChange,
  updateScoreForWeightChange,
} from "@architecture/Score.ts";
import { IDENTITY } from "@methods/activations/types/IDENTITY.ts";

/**
 * Test suite for incremental score update optimisation.
 * Issue #1045: Implement incremental score update for weight-only mutations.
 *
 * When MOD_WEIGHT or MOD_BIAS mutations occur, rather than invalidating the
 * entire score cache and recalculating everything, we can incrementally update
 * only the weight/bias-related penalty components.
 */

function createSimpleCreature(): Creature {
  const creature = new Creature(2, 1, {
    layers: [{ count: 2, squash: IDENTITY.NAME }],
    outputLayer: { squash: IDENTITY.NAME },
  });
  return creature;
}

Deno.test("IncrementalScoreUpdate: full and incremental scores match a hand-worked literal", () => {
  const creature = Creature.fromJSON({
    input: 3,
    output: 1,
    semanticVersion: "4.2.1",
    neurons: [
      { type: "hidden", uuid: "gate", squash: "IF", bias: 1 },
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 1 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "gate", weight: 1, type: "condition" },
      { fromUUID: "input-1", toUUID: "gate", weight: 10, type: "positive" },
      { fromUUID: "input-2", toUUID: "gate", weight: 100, type: "negative" },
      { fromUUID: "gate", toUUID: "output-0", weight: 1 },
    ],
  });
  // At error 0.1 and growth cost 0.001: structure costs 0.00143 (one
  // hidden neuron, four synapses, IF complexity 3). Six weights/biases have
  // penalty sum 0.24975, mean 0.041625, costing 0.0041625 initially.
  assertEquals(calculate(creature, 0.1, 0.001), 0.8944075);

  // Moving 10 to 1000 makes the sum 0.41625, mean 0.069375, cost 0.0069375.
  const incremental = updateScoreForWeightChange(
    creature,
    0.1,
    0.001,
    10,
    1000,
  );
  assertEquals(incremental, 0.8916325);
  creature.synapses[1].weight = 1000;
  creature.invalidateScoreCache();
  assertEquals(calculate(creature, 0.1, 0.001), 0.8916325);
  assertEquals(creature.semanticVersion, "4.2.1");
});

Deno.test("IncrementalScoreUpdate: weight change should produce same score as full recalculation", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score to populate the cache
  calculate(creature, error, growthCost);

  // Get a synapse and record its old weight
  const synapse = creature.synapses[0];
  const oldWeight = synapse.weight;
  const newWeight = oldWeight + 5.0; // Significant weight change

  // Calculate what the new score should be with incremental update
  const incrementalScore = updateScoreForWeightChange(
    creature,
    error,
    growthCost,
    oldWeight,
    newWeight,
  );

  // Now actually change the weight and do full recalculation
  synapse.weight = newWeight;
  creature.invalidateScoreCache();
  const fullRecalcScore = calculate(creature, error, growthCost);

  // Incremental score should match full recalculation
  assertEquals(
    incrementalScore,
    fullRecalcScore,
    `Incremental score (${incrementalScore}) should match full recalc (${fullRecalcScore})`,
  );
});

Deno.test("IncrementalScoreUpdate: bias change should produce same score as full recalculation", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score to populate the cache
  calculate(creature, error, growthCost);

  // Get a non-input neuron and record its old bias
  const neuron = creature.neurons[creature.input];
  const oldBias = neuron.bias;
  const newBias = oldBias + 5.0; // Significant bias change

  // Calculate what the new score should be with incremental update
  const incrementalScore = updateScoreForBiasChange(
    creature,
    error,
    growthCost,
    oldBias,
    newBias,
  );

  // Now actually change the bias and do full recalculation
  neuron.bias = newBias;
  creature.invalidateScoreCache();
  const fullRecalcScore = calculate(creature, error, growthCost);

  // Incremental score should match full recalculation
  assertEquals(
    incrementalScore,
    fullRecalcScore,
    `Incremental score (${incrementalScore}) should match full recalc (${fullRecalcScore})`,
  );
});

Deno.test("IncrementalScoreUpdate: cache should be updated after incremental weight update", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score to populate cache
  calculate(creature, error, growthCost);
  const initialCache = creature.cachedScoreComponents!;

  // Get a synapse and modify it
  const synapse = creature.synapses[0];
  const oldWeight = synapse.weight;
  const newWeight = oldWeight + 10.0;

  // Use incremental update
  updateScoreForWeightChange(creature, error, growthCost, oldWeight, newWeight);

  // Update the actual weight
  synapse.weight = newWeight;

  // Cache should be updated, not invalidated
  assertNotEquals(
    creature.cachedScoreComponents,
    undefined,
    "Cache should be updated, not invalidated after incremental update",
  );

  // The maxWeightBias or avgWeightBias should have changed
  const newCache = creature.cachedScoreComponents!;
  const maxChanged = newCache.maxWeightBias !== initialCache.maxWeightBias;
  const avgChanged = newCache.avgWeightBias !== initialCache.avgWeightBias;

  assertEquals(
    maxChanged || avgChanged,
    true,
    "At least one of maxWeightBias or avgWeightBias should have changed",
  );
});

Deno.test("IncrementalScoreUpdate: cache should be updated after incremental bias update", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score to populate cache
  calculate(creature, error, growthCost);
  const initialCache = creature.cachedScoreComponents!;

  // Get a non-input neuron and modify its bias
  const neuron = creature.neurons[creature.input];
  const oldBias = neuron.bias;
  const newBias = oldBias + 10.0;

  // Use incremental update
  updateScoreForBiasChange(creature, error, growthCost, oldBias, newBias);

  // Update the actual bias
  neuron.bias = newBias;

  // Cache should be updated, not invalidated
  assertNotEquals(
    creature.cachedScoreComponents,
    undefined,
    "Cache should be updated, not invalidated after incremental update",
  );

  // The maxWeightBias or avgWeightBias should have changed
  const newCache = creature.cachedScoreComponents!;
  const maxChanged = newCache.maxWeightBias !== initialCache.maxWeightBias;
  const avgChanged = newCache.avgWeightBias !== initialCache.avgWeightBias;

  assertEquals(
    maxChanged || avgChanged,
    true,
    "At least one of maxWeightBias or avgWeightBias should have changed",
  );
});

Deno.test("IncrementalScoreUpdate: structure components should remain unchanged after weight update", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score
  calculate(creature, error, growthCost);
  const initialCache = creature.cachedScoreComponents!;
  const initialHiddenCount = initialCache.hiddenNeuronCount;
  const initialSquashPenalty = initialCache.squashComplexityPenalty;

  // Perform weight update
  const synapse = creature.synapses[0];
  const oldWeight = synapse.weight;
  const newWeight = oldWeight + 10.0;

  updateScoreForWeightChange(creature, error, growthCost, oldWeight, newWeight);
  synapse.weight = newWeight;

  // Structure-related cached values should remain the same
  const newCache = creature.cachedScoreComponents!;
  assertEquals(
    newCache.hiddenNeuronCount,
    initialHiddenCount,
    "Hidden neuron count should not change for weight-only mutation",
  );
  assertEquals(
    newCache.squashComplexityPenalty,
    initialSquashPenalty,
    "Squash complexity penalty should not change for weight-only mutation",
  );
});

Deno.test("IncrementalScoreUpdate: structure components should remain unchanged after bias update", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score
  calculate(creature, error, growthCost);
  const initialCache = creature.cachedScoreComponents!;
  const initialHiddenCount = initialCache.hiddenNeuronCount;
  const initialSquashPenalty = initialCache.squashComplexityPenalty;

  // Perform bias update
  const neuron = creature.neurons[creature.input];
  const oldBias = neuron.bias;
  const newBias = oldBias + 10.0;

  updateScoreForBiasChange(creature, error, growthCost, oldBias, newBias);
  neuron.bias = newBias;

  // Structure-related cached values should remain the same
  const newCache = creature.cachedScoreComponents!;
  assertEquals(
    newCache.hiddenNeuronCount,
    initialHiddenCount,
    "Hidden neuron count should not change for bias-only mutation",
  );
  assertEquals(
    newCache.squashComplexityPenalty,
    initialSquashPenalty,
    "Squash complexity penalty should not change for bias-only mutation",
  );
});

Deno.test("IncrementalScoreUpdate: multiple weight changes should accumulate correctly", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score
  calculate(creature, error, growthCost);

  // Make multiple weight changes incrementally
  for (let i = 0; i < Math.min(3, creature.synapses.length); i++) {
    const synapse = creature.synapses[i];
    const oldWeight = synapse.weight;
    const newWeight = oldWeight + (i + 1) * 2.0;

    updateScoreForWeightChange(
      creature,
      error,
      growthCost,
      oldWeight,
      newWeight,
    );
    synapse.weight = newWeight;
  }

  // Get the score after incremental updates
  const incrementalScore = calculate(creature, error, growthCost);

  // Verify by doing a full recalculation
  creature.invalidateScoreCache();
  const fullRecalcScore = calculate(creature, error, growthCost);

  assertEquals(
    incrementalScore,
    fullRecalcScore,
    `After multiple updates, incremental (${incrementalScore}) should match full (${fullRecalcScore})`,
  );
});

Deno.test("IncrementalScoreUpdate: should handle negative weight changes", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score
  calculate(creature, error, growthCost);

  // Get a synapse and make a negative weight change
  const synapse = creature.synapses[0];
  const oldWeight = synapse.weight;
  const newWeight = -Math.abs(oldWeight) - 5.0; // Ensure negative

  // Calculate with incremental update
  const incrementalScore = updateScoreForWeightChange(
    creature,
    error,
    growthCost,
    oldWeight,
    newWeight,
  );

  // Apply the change and do full recalculation
  synapse.weight = newWeight;
  creature.invalidateScoreCache();
  const fullRecalcScore = calculate(creature, error, growthCost);

  assertEquals(
    incrementalScore,
    fullRecalcScore,
    "Incremental score should match for negative weight changes",
  );
});

Deno.test("IncrementalScoreUpdate: should handle zero weight changes", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Calculate initial score to populate the cache
  calculate(creature, error, growthCost);

  // Get a synapse and change to zero
  const synapse = creature.synapses[0];
  const oldWeight = synapse.weight;
  const newWeight = 0;

  // Calculate with incremental update
  const incrementalScore = updateScoreForWeightChange(
    creature,
    error,
    growthCost,
    oldWeight,
    newWeight,
  );

  // Apply the change and do full recalculation
  synapse.weight = newWeight;
  creature.invalidateScoreCache();
  const fullRecalcScore = calculate(creature, error, growthCost);

  assertEquals(
    incrementalScore,
    fullRecalcScore,
    "Incremental score should match for zero weight",
  );
});

// NOTE: Performance benchmark tests have been moved to bench/IncrementalScoreUpdate.ts
// Unit tests should only verify correctness, not performance timings.
// Performance tests are flaky when run in parallel (issue #1181).

Deno.test("IncrementalScoreUpdate: should work when cache is empty", () => {
  const creature = createSimpleCreature();
  const growthCost = 0.0001;
  const error = 0.1;

  // Don't calculate score first - cache is empty
  assertEquals(
    creature.cachedScoreComponents,
    undefined,
    "Cache should be empty initially",
  );

  // Get a synapse
  const synapse = creature.synapses[0];
  const oldWeight = synapse.weight;
  const newWeight = oldWeight + 5.0;

  // Incremental update should work even with empty cache
  // (it should build the cache first)
  const incrementalScore = updateScoreForWeightChange(
    creature,
    error,
    growthCost,
    oldWeight,
    newWeight,
  );

  // Apply the change and verify
  synapse.weight = newWeight;
  creature.invalidateScoreCache();
  const fullRecalcScore = calculate(creature, error, growthCost);

  assertEquals(
    incrementalScore,
    fullRecalcScore,
    "Incremental update should work correctly even when cache was initially empty",
  );
});
