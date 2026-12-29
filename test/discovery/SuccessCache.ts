import { assert, assertEquals, assertThrows } from "@std/assert";
import { buildCacheKey } from "@discovery/FailureCache.ts";
import {
  archiveSuccessByKeySync,
  getSuccessfulRemovalDetails,
  getSuccessfulRemovalNeuronIds,
  listSuccessEntriesSync,
  recordSuccessSync,
} from "@discovery/SuccessCache.ts";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import {
  closeRustLibrary,
  getDiscoveryVersion,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { makeSimpleCreature } from "../fixtures/SimpleCreatures.ts";

/**
 * What this side hands to the success cache and gets back. The cache itself is
 * Rust, and so are its tests: `neat-ai/tests/success_cache.rs`.
 */

const METADATA = {
  originalScore: 0.5,
  candidateScore: 0.75,
  scoreDelta: 0.25,
  originalError: 0.5,
  error: 0.125,
};

/** A candidate that takes the hidden neuron of `creature` out. */
function removal() {
  const creature = makeSimpleCreature();
  const candidate: DiscoveryCandidate = {
    creature,
    change: {
      type: "remove-low-impact",
      removalCandidate: {
        neuronUuid: "hidden-1",
        totalError: 5,
        impact: 0.001,
        reason: "Low impact",
      },
    },
  };
  return { candidate, creature };
}

Deno.test("a recorded success holds all that is known about it", async () => {
  const ends = { fromNeuronUuid: "input-0", toNeuronUuid: "output-0" };
  const expected = {
    targetNeuronImpact: 1,
    expectedCreatureErrorReduction: 0.02,
    expectedCreatureScoreGain: 0.01,
    improvedCount: 80,
    totalCount: 100,
  };
  const neuron = {
    ...ends,
    incomingWeight: 0.1,
    outgoingWeight: 0.2,
    bias: 0.01,
    squash: "TANH",
  };
  // The kinds of evidence that the failure cache's test does not have.
  const evidence = {
    coordinatedStructuralCandidate: {
      type: "coordinated_structural" as const,
      expectedCreatureScoreGain: 0.123,
      operations: [
        { type: "removeSynapse" as const, ...ends },
        { type: "addSynapse" as const, ...ends, weight: 0.9 },
      ],
    },
    neuronDetails: neuron,
    neuronCandidate: { ...neuron, ...expected },
    synapseCandidate: { ...ends, weight: 0.5, ...expected },
    squashCandidate: {
      neuronUuid: "output-0",
      previousSquash: "IDENTITY",
      squash: "TANH",
      expectedCreatureScoreGain: 0.01,
      improvedError: 0.9,
      currentError: 1,
    },
  };
  const creature = makeSimpleCreature();
  const candidate: DiscoveryCandidate = {
    creature,
    change: {
      type: "coordinated-structural",
      description: "🧩 Coordinated",
      ...evidence,
    },
  };
  const tempDir = await Deno.makeTempDir();
  try {
    const before = Temporal.Now.instant();
    recordSuccessSync(tempDir, candidate, METADATA, creature);
    const after = Temporal.Now.instant();

    const key = buildCacheKey(candidate);
    const entries = listSuccessEntriesSync(tempDir);
    const path = `${tempDir}/coordinated-structural/${key}.json`;
    assertEquals(entries, [JSON.parse(await Deno.readTextFile(path))]);

    const { timestamp, ...entry } = entries[0];
    const version = getDiscoveryVersion();
    assertEquals(entry, {
      wireSchemaVersion: 2,
      key,
      changeType: "coordinated-structural",
      description: "🧩 Coordinated",
      ...METADATA,
      // Only where the NEAT-AI-Discovery library is installed.
      ...(version && { discoveryVersion: version }),
      rustRequest: evidence,
    });
    assert(timestamp);
    const written = Temporal.Instant.from(timestamp);
    assert(Temporal.Instant.compare(before, written) <= 0, timestamp);
    assert(Temporal.Instant.compare(written, after) <= 0, timestamp);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
    closeRustLibrary();
  }
});

Deno.test("a removal that helped is known until it is archived", async () => {
  const { candidate, creature } = removal();
  const timestamp = "2026-01-02T03:04:05Z";
  const tempDir = await Deno.makeTempDir();
  const cacheDir = `${tempDir}/success`;
  try {
    assertEquals(getSuccessfulRemovalNeuronIds(cacheDir), new Set());
    recordSuccessSync(
      cacheDir,
      candidate,
      { ...METADATA, timestamp },
      creature,
    );
    assertEquals(getSuccessfulRemovalDetails(cacheDir), [{
      neuronUuid: "hidden-1",
      scoreDelta: 0.25,
      candidateScore: 0.75,
      originalScore: 0.5,
      timestamp,
    }]);
    assertEquals(
      getSuccessfulRemovalNeuronIds(cacheDir),
      new Set(["hidden-1"]),
    );

    const key = buildCacheKey(candidate);
    archiveSuccessByKeySync(cacheDir, "remove-low-impact", key);
    assertEquals(getSuccessfulRemovalNeuronIds(cacheDir), new Set());
    const path = `${tempDir}/obsolete/remove-low-impact/${key}.json`;
    assertEquals(JSON.parse(await Deno.readTextFile(path)).key, key);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
    closeRustLibrary();
  }
});

Deno.test("a damaged success stops every call that reads it", async () => {
  const { candidate, creature } = removal();
  const tempDir = await Deno.makeTempDir();
  try {
    const folder = `${tempDir}/remove-low-impact`;
    const path = `${folder}/${buildCacheKey(candidate)}.json`;
    await Deno.mkdir(folder);
    await Deno.writeTextFile(path, "{ this is not valid json");
    for (
      const call of [
        () => recordSuccessSync(tempDir, candidate, METADATA, creature),
        () => listSuccessEntriesSync(tempDir),
        () => getSuccessfulRemovalDetails(tempDir),
      ]
    ) {
      assertThrows(call, DiscoveryError, path);
    }
  } finally {
    await Deno.remove(tempDir, { recursive: true });
    closeRustLibrary();
  }
});
