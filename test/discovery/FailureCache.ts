import { assert, assertEquals } from "@std/assert";
import {
  buildCacheKey,
  isCandidateCachedSync,
  recordFailureSync,
} from "@discovery/FailureCache.ts";
import type { DiscoveryCandidate } from "@discovery/DiscoveryCandidates.ts";
import { Creature } from "@creature";
import {
  closeRustLibrary,
  getDiscoveryVersion,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscovery.ts";
import { makeSimpleCreature } from "../fixtures/SimpleCreatures.ts";

/**
 * What this side hands to the failure cache. The cache itself is Rust, and so
 * are its tests: `neat-ai/tests/failure_cache.rs`.
 */

Deno.test("a failure on a large creature blocks only its own change", async () => {
  // Issue #4518: the key was the start of the creature's description, which
  // every change to the same large creature shares.
  const candidates = [1, 7, 19].map((input): DiscoveryCandidate => {
    const uuids = Array.from({ length: 20 }, (_, i) => `hidden-${i}`);
    const creature = Creature.fromJSON({
      input: 20,
      output: 1,
      neurons: [
        ...uuids.map((uuid) => ({
          type: "hidden" as const,
          uuid,
          squash: "TANH",
          bias: 1,
        })),
        { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
      ],
      synapses: [
        ...uuids.flatMap((uuid) => [
          { fromUUID: "input-0", toUUID: uuid, weight: 1 },
          { fromUUID: uuid, toUUID: "output-0", weight: 1 },
        ]),
        { fromUUID: `input-${input}`, toUUID: `hidden-${input}`, weight: 1 },
      ],
    });
    return { creature, change: { type: "add-synapses" } };
  });
  const tempDir = await Deno.makeTempDir();
  const cached = () =>
    candidates.map((candidate) => isCandidateCachedSync(tempDir, candidate));
  try {
    assertEquals(cached(), [false, false, false]);
    recordFailureSync(tempDir, candidates[0], {
      originalScore: 0.5,
      candidateScore: 0.4,
      scoreDelta: -0.1,
      error: 0.6,
    });
    assertEquals(cached(), [true, false, false]);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
    closeRustLibrary();
  }
});

Deno.test("a recorded failure holds all that is known about it", async () => {
  const synapse = { fromNeuronUuid: "input-0", toNeuronUuid: "hidden-1" };
  const evidence = {
    removalCandidate: {
      neuronUuid: "hidden-1",
      totalError: 5,
      impact: 0.00861,
      reason: "High error but very low impact",
    },
    harmfulNeuronCandidate: {
      neuronUuid: "hidden-1",
      errorMagnitude: 1.5e11,
      expectedCreatureScoreGain: 0.05,
      sampleCount: 100,
      averageActivation: 0.75,
    },
    harmfulSynapseCandidate: {
      ...synapse,
      weight: -0.5,
      targetNeuronImpact: 1,
      expectedCreatureErrorReduction: 0,
      expectedCreatureScoreGain: 0.03,
      improvedCount: 80,
      totalCount: 100,
    },
    synapseDetails: synapse,
  };
  const creature = makeSimpleCreature();
  const candidate: DiscoveryCandidate = {
    creature,
    change: { type: "remove-synapse", description: "✂️ Removed", ...evidence },
  };
  const metadata = {
    originalScore: 0.5,
    candidateScore: -1,
    scoreDelta: -1.5,
    // What a worker answers when it could not evaluate the candidate.
    error: Number.POSITIVE_INFINITY,
    originalError: 0.5,
  };
  const tempDir = await Deno.makeTempDir();
  try {
    const before = Temporal.Now.instant();
    recordFailureSync(tempDir, candidate, metadata, creature);
    const after = Temporal.Now.instant();

    const key = buildCacheKey(candidate);
    const path = `${tempDir}/remove-synapse/${key}.json`;
    const { timestamp, ...entry } = JSON.parse(await Deno.readTextFile(path));
    const version = getDiscoveryVersion();
    assertEquals(entry, {
      wireSchemaVersion: 2,
      key,
      changeType: "remove-synapse",
      description: "✂️ Removed",
      ...metadata,
      error: null,
      // Only where the NEAT-AI-Discovery library is installed.
      ...(version && { discoveryVersion: version }),
      rustRequest: evidence,
      synapseDetails: synapse,
    });
    const written = Temporal.Instant.from(timestamp);
    assert(Temporal.Instant.compare(before, written) <= 0, timestamp);
    assert(Temporal.Instant.compare(written, after) <= 0, timestamp);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
    closeRustLibrary();
  }
});
