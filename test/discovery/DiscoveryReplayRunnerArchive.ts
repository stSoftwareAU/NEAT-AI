import { assertEquals, assertExists } from "@std/assert";
import { Creature } from "@creature";
import { DiscoveryReplayRunner } from "@discovery/DiscoveryReplayRunner.ts";
import { DISCOVERY_WIRE_SCHEMA_VERSION } from "@discovery/DiscoveryWireFormat.ts";
import type { SuccessCacheEntry } from "@discovery/SuccessCache.ts";
import { makeForwardOnlyCreature as makeBaseCreature } from "../fixtures/SimpleCreatures.ts";

function makeEntry(overrides: Partial<SuccessCacheEntry>): SuccessCacheEntry {
  return {
    wireSchemaVersion: overrides.wireSchemaVersion ??
      DISCOVERY_WIRE_SCHEMA_VERSION,
    key: overrides.key ?? "k",
    changeType: overrides.changeType ?? "add-synapses",
    description: overrides.description,
    originalScore: overrides.originalScore ?? 0.5,
    candidateScore: overrides.candidateScore ?? 0.6,
    scoreDelta: overrides.scoreDelta ?? 0.1,
    error: overrides.error ?? 0.4,
    originalError: overrides.originalError ?? 0.5,
    timestamp: overrides.timestamp ?? new Date().toISOString(),
    rustRequest: overrides.rustRequest,
    actualCreatureChange: overrides.actualCreatureChange,
    discoveryVersion: overrides.discoveryVersion,
  };
}

Deno.test("DiscoveryReplayRunner archives obsolete entries instead of deleting", async () => {
  const base = makeBaseCreature();

  const successfulEntry = makeEntry({
    key: "k1",
    changeType: "add-synapses",
    scoreDelta: 0.1,
  });

  const obsoleteEntry = makeEntry({
    key: "k2",
    changeType: "change-squash",
    scoreDelta: 0.05,
  });

  const archived: Array<{ key: string; changeType: string }> = [];

  const runner = new DiscoveryReplayRunner({
    listEntries: (_dir) => [successfulEntry, obsoleteEntry],
    archiveEntry: (_dir, entry) =>
      archived.push({ key: entry.key, changeType: entry.changeType }),
    applyEntry: (current, entry) => {
      const clone = Creature.fromJSON(current.exportJSON());
      clone.uuid = `${current.uuid ?? "base"}-${entry.key}`;
      return clone;
    },
    evaluateError: (c) => {
      const id = c.uuid ?? "";
      if (id === "") return Promise.resolve({ error: 0, score: 0.5 });
      if (id.endsWith("-k1")) return Promise.resolve({ error: 0, score: 0.6 }); // success
      if (id.endsWith("-k2")) return Promise.resolve({ error: 0, score: 0.49 }); // obsolete
      return Promise.resolve({ error: 0, score: 0.5 });
    },
  });

  base.uuid = "base";

  const result = await runner.replayDir({
    creature: base,
    dataDir: "/tmp/does-not-matter",
    options: {
      discoverySuccessCacheDir: "/tmp/does-not-matter",
      costOfGrowth: 0,
      discoveryReplayMaxSingles: 10,
      discoveryReplayMaxPairwise: 10,
      discoveryReplayMaxTriples: 10,
      threads: 1,
    },
  });

  assertEquals(result.evaluatedSingles, 2);
  assertEquals(result.pruned, 1);

  // Verify the obsolete entry was archived
  assertEquals(archived, [{ key: "k2", changeType: "change-squash" }]);

  // Verify the successful entry is still reported as an improvement
  assertExists(result.improvement);
  assertEquals(result.improvement.changeType, "add-synapses");
});
