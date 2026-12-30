/**
 * Regression tests for Issue #2349: creature JSON files must always carry
 * a valid semanticVersion when written to disk.
 *
 * Covers:
 * - fromJSON with empty / undefined / missing semanticVersion
 * - Constructor with empty semanticVersion
 * - exportJSON always produces a valid version
 *
 * What a saved file has is in `neat-ai/src/calls/checkpoint/tests.rs`.
 */

import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import { CURRENT_CREATURE_SEMANTIC_VERSION } from "@creature";

((globalThis as unknown) as { DEBUG: boolean }).DEBUG = true;

// ---------- fromJSON with empty/missing semanticVersion ----------

Deno.test(
  "fromJSON with empty semanticVersion defaults to current version",
  () => {
    const json = {
      neurons: [
        {
          type: "hidden" as const,
          squash: "LOGISTIC",
          bias: 0.1,
          uuid: "sv-guard-1111",
        },
        {
          type: "output" as const,
          squash: "IDENTITY",
          bias: 0.0,
          uuid: "output-0",
        },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "sv-guard-1111", weight: 1.0 },
        { fromUUID: "sv-guard-1111", toUUID: "output-0", weight: 0.5 },
      ],
      input: 1,
      output: 1,
      semanticVersion: "",
    };

    const creature = Creature.fromJSON(json);
    assertEquals(
      creature.semanticVersion,
      CURRENT_CREATURE_SEMANTIC_VERSION,
      "Empty semanticVersion should be replaced with current version",
    );
    assertEquals(
      creature.semanticVersion,
      CURRENT_CREATURE_SEMANTIC_VERSION,
      "Resulting version must be writeable",
    );
  },
);

Deno.test(
  "fromJSON with undefined semanticVersion defaults to current version",
  () => {
    const json = {
      neurons: [
        {
          type: "hidden" as const,
          squash: "LOGISTIC",
          bias: 0.1,
          uuid: "sv-guard-2222",
        },
        {
          type: "output" as const,
          squash: "IDENTITY",
          bias: 0.0,
          uuid: "output-0",
        },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "sv-guard-2222", weight: 1.0 },
        { fromUUID: "sv-guard-2222", toUUID: "output-0", weight: 0.5 },
      ],
      input: 1,
      output: 1,
    };

    const creature = Creature.fromJSON(json);
    assertEquals(
      creature.semanticVersion,
      CURRENT_CREATURE_SEMANTIC_VERSION,
      `semanticVersion "${creature.semanticVersion}" should be valid writeable version`,
    );
  },
);

// ---------- Constructor edge case ----------

Deno.test(
  "constructor with empty semanticVersion uses default",
  () => {
    const creature = new Creature(1, 1, {
      semanticVersion: "",
    });
    assertEquals(
      creature.semanticVersion,
      CURRENT_CREATURE_SEMANTIC_VERSION,
      "Empty string semanticVersion should be replaced by default",
    );
  },
);

// ---------- exportJSON always has valid semanticVersion ----------

Deno.test(
  "exportJSON includes valid semanticVersion after fromJSON with empty version",
  () => {
    const json = {
      neurons: [
        {
          type: "hidden" as const,
          squash: "LOGISTIC",
          bias: 0.1,
          uuid: "sv-guard-3333",
        },
        {
          type: "output" as const,
          squash: "IDENTITY",
          bias: 0.0,
          uuid: "output-0",
        },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "sv-guard-3333", weight: 1.0 },
        { fromUUID: "sv-guard-3333", toUUID: "output-0", weight: 0.5 },
      ],
      input: 1,
      output: 1,
      semanticVersion: "",
    };

    const creature = Creature.fromJSON(json);
    const exported = creature.exportJSON();

    assert(
      exported.semanticVersion !== undefined && exported.semanticVersion !== "",
      `exportJSON must never produce empty semanticVersion, got: "${exported.semanticVersion}"`,
    );
    assertEquals(
      exported.semanticVersion,
      CURRENT_CREATURE_SEMANTIC_VERSION,
      `exportJSON semanticVersion "${exported.semanticVersion}" must be a valid writeable version`,
    );
  },
);

Deno.test(
  "exportJSON includes valid semanticVersion for a new creature",
  () => {
    const creature = new Creature(2, 1);
    const exported = creature.exportJSON();

    assertEquals(
      exported.semanticVersion,
      CURRENT_CREATURE_SEMANTIC_VERSION,
      `New creature exportJSON must have valid version, got: "${exported.semanticVersion}"`,
    );
  },
);

// ---------- Round-trip with empty version ----------

Deno.test(
  "round-trip: fromJSON(empty version) → exportJSON → fromJSON preserves valid version",
  () => {
    const json = {
      neurons: [
        {
          type: "hidden" as const,
          squash: "LOGISTIC",
          bias: 0.1,
          uuid: "sv-guard-4444",
        },
        {
          type: "output" as const,
          squash: "IDENTITY",
          bias: 0.0,
          uuid: "output-0",
        },
      ],
      synapses: [
        { fromUUID: "input-0", toUUID: "sv-guard-4444", weight: 1.0 },
        { fromUUID: "sv-guard-4444", toUUID: "output-0", weight: 0.5 },
      ],
      input: 1,
      output: 1,
      semanticVersion: "",
    };

    const creature1 = Creature.fromJSON(json);
    const exported1 = creature1.exportJSON();
    const creature2 = Creature.fromJSON(exported1);
    const exported2 = creature2.exportJSON();

    assertEquals(
      exported1.semanticVersion,
      exported2.semanticVersion,
      "Version must be stable across round-trips",
    );
    assertEquals(
      exported2.semanticVersion,
      CURRENT_CREATURE_SEMANTIC_VERSION,
      "Version must remain valid after round-trip",
    );
  },
);
