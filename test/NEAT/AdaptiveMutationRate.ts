import { assertEquals, assertThrows } from "@std/assert";
import { createNeatConfig } from "@config/NeatConfig.ts";

/**
 * The options of the adaptive mutation rate. What they do is tested in
 * `neat-ai/src/mutation`.
 *
 * Issue #1037: Implement adaptive mutation rate for large creatures.
 *
 * Large creatures have a massive search space. Adding more structure
 * (ADD_NODE, ADD_CONNECTION) makes the search space exponentially larger
 * while rarely improving fitness.
 *
 * The adaptive mutation rate feature:
 * - Small creatures (< medium threshold): Normal topology mutation rates
 * - Medium creatures (>= medium, < large threshold): Reduced topology expansion
 * - Large creatures (>= large threshold): Focus on MOD_WEIGHT, MOD_BIAS
 */

Deno.test(
  "AdaptiveMutation: config defaults are applied when not specified",
  () => {
    const config = createNeatConfig({});

    // Check defaults are set
    assertEquals(
      config.adaptiveMutationThresholds.medium,
      100,
      "Default medium threshold should be 100 neurons",
    );
    assertEquals(
      config.adaptiveMutationThresholds.large,
      300,
      "Default large threshold should be 300 neurons",
    );
    assertEquals(
      config.adaptiveMutationThresholds.largeTopologyWeight,
      0.1,
      "Default large topology weight should be 0.1 (10%)",
    );
  },
);

Deno.test(
  "AdaptiveMutation: config accepts custom threshold values",
  () => {
    const config = createNeatConfig({
      adaptiveMutationThresholds: {
        medium: 50,
        large: 200,
        largeTopologyWeight: 0.05,
      },
    });

    assertEquals(
      config.adaptiveMutationThresholds.medium,
      50,
      "Custom medium threshold should be 50 neurons",
    );
    assertEquals(
      config.adaptiveMutationThresholds.large,
      200,
      "Custom large threshold should be 200 neurons",
    );
    assertEquals(
      config.adaptiveMutationThresholds.largeTopologyWeight,
      0.05,
      "Custom large topology weight should be 0.05 (5%)",
    );
  },
);

Deno.test(
  "AdaptiveMutation: config allows partial overrides with defaults",
  () => {
    const config = createNeatConfig({
      adaptiveMutationThresholds: {
        medium: 150,
      },
    });

    assertEquals(
      config.adaptiveMutationThresholds.medium,
      150,
      "Custom medium threshold should be 150 neurons",
    );
    assertEquals(
      config.adaptiveMutationThresholds.large,
      300,
      "Default large threshold should be used: 300 neurons",
    );
    assertEquals(
      config.adaptiveMutationThresholds.largeTopologyWeight,
      0.1,
      "Default large topology weight should be used: 0.1 (10%)",
    );
  },
);

Deno.test(
  "AdaptiveMutation: config validates medium threshold is positive integer",
  () => {
    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            medium: -10,
          },
        });
      },
      Error,
      "medium",
      "Should reject negative medium threshold",
    );

    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            medium: 0,
          },
        });
      },
      Error,
      "medium",
      "Should reject zero medium threshold",
    );

    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            medium: 50.5,
          },
        });
      },
      Error,
      "medium",
      "Should reject non-integer medium threshold",
    );
  },
);

Deno.test(
  "AdaptiveMutation: config validates large threshold is positive integer",
  () => {
    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            large: -10,
          },
        });
      },
      Error,
      "large",
      "Should reject negative large threshold",
    );

    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            large: 0,
          },
        });
      },
      Error,
      "large",
      "Should reject zero large threshold",
    );

    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            large: 100.5,
          },
        });
      },
      Error,
      "large",
      "Should reject non-integer large threshold",
    );
  },
);

Deno.test(
  "AdaptiveMutation: config validates large threshold is greater than medium",
  () => {
    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            medium: 200,
            large: 100,
          },
        });
      },
      Error,
      "large",
      "Should reject large threshold smaller than medium",
    );

    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            medium: 100,
            large: 100,
          },
        });
      },
      Error,
      "large",
      "Should reject large threshold equal to medium",
    );
  },
);

Deno.test(
  "AdaptiveMutation: config validates largeTopologyWeight is between 0 and 1",
  () => {
    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            largeTopologyWeight: -0.1,
          },
        });
      },
      Error,
      "largeTopologyWeight",
      "Should reject negative topology weight",
    );

    assertThrows(
      () => {
        createNeatConfig({
          adaptiveMutationThresholds: {
            largeTopologyWeight: 1.5,
          },
        });
      },
      Error,
      "largeTopologyWeight",
      "Should reject topology weight greater than 1",
    );
  },
);

Deno.test(
  "AdaptiveMutation: config allows edge case values for largeTopologyWeight",
  () => {
    // Should allow 0 (completely disable topology mutations for large creatures)
    const configZero = createNeatConfig({
      adaptiveMutationThresholds: {
        largeTopologyWeight: 0,
      },
    });
    assertEquals(
      configZero.adaptiveMutationThresholds.largeTopologyWeight,
      0,
      "Should allow 0 for largeTopologyWeight",
    );

    // Should allow 1 (normal topology mutations for large creatures)
    const configOne = createNeatConfig({
      adaptiveMutationThresholds: {
        largeTopologyWeight: 1,
      },
    });
    assertEquals(
      configOne.adaptiveMutationThresholds.largeTopologyWeight,
      1,
      "Should allow 1 for largeTopologyWeight",
    );
  },
);
