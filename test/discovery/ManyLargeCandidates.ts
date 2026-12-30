import { assert, assertEquals } from "@std/assert";
import type { SynapseExport } from "@architecture/SynapseInterfaces.ts";
import { Creature } from "@creature";
import {
  buildCombinedFromSuccessful,
  buildDiscoveryCandidates,
} from "@discovery/DiscoveryCandidates.ts";

/**
 * V8 allows no text longer than half a gigabyte. A creature of 11,370 hidden
 * neurons is 4 MB, so the text of 128 candidates of it in one answer was too
 * long, and discovery stopped before it scored any (Issue #4614). A test of
 * that size takes gigabytes of memory. This one checks what makes the size of
 * the whole irrelevant: no text that crosses holds more than one creature.
 */

function makeCreature(hidden: number): Creature {
  const uuids = Array.from({ length: hidden }, (_, at) => `hidden-${at}`);
  const synapses: SynapseExport[] = uuids.flatMap((uuid, at) => [
    { fromUUID: "input-0", toUUID: uuid, weight: Math.sin(at + 1) },
    { fromUUID: uuid, toUUID: "output-0", weight: Math.cos(at + 1) },
  ]);
  return Creature.fromJSON({
    input: 1,
    output: 1,
    neurons: [
      ...uuids.map((uuid) => ({
        type: "hidden" as const,
        uuid,
        squash: "IDENTITY",
        bias: 0.1,
      })),
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses,
  });
}

/** The longest text that `run` turned into bytes or read from them. */
function longestText(run: () => void): number {
  const { encode } = TextEncoder.prototype;
  const { decode } = TextDecoder.prototype;
  let longest = 0;
  TextEncoder.prototype.encode = function (text) {
    longest = Math.max(longest, text?.length ?? 0);
    return encode.call(this, text);
  };
  TextDecoder.prototype.decode = function (...given) {
    const text = decode.apply(this, given);
    longest = Math.max(longest, text.length);
    return text;
  };
  try {
    run();
  } finally {
    TextEncoder.prototype.encode = encode;
    TextDecoder.prototype.decode = decode;
  }
  return longest;
}

Deno.test("no text holds the creatures of more than one candidate", () => {
  const creature = makeCreature(400);
  const removed = Array.from({ length: 128 }, (_, at) => `hidden-${at * 3}`);
  const discovery = {
    ID: "test",
    removalCandidates: removed.map((neuronUuid) => ({
      neuronUuid,
      impact: 0.1,
    })),
  };
  // As long as the creature is after its changes, and then some.
  const oneCreature = JSON.stringify(creature.exportJSON()).length * 1.5;

  let candidates: ReturnType<typeof buildDiscoveryCandidates> = [];
  const singles = { skipCombinedCandidates: true };
  assert(
    longestText(() => {
      // deno-lint-ignore no-explicit-any
      const found = discovery as any;
      candidates = buildDiscoveryCandidates(creature, found, singles);
    }) < oneCreature,
  );
  assertEquals(candidates.length, removed.length);
  for (const [at, { creature: { neurons }, change }] of candidates.entries()) {
    assertEquals(neurons.length, creature.neurons.length - 1);
    const { neuronUuid } = change.removalCandidate!;
    assertEquals(neuronUuid, removed[at]);
    assert(!neurons.some(({ uuid }) => uuid === neuronUuid));
  }

  let combined: typeof candidates = [];
  assert(
    longestText(() => {
      combined = buildCombinedFromSuccessful(
        creature,
        "test",
        candidates.slice(0, 4),
      );
    }) < oneCreature,
  );
  assert(combined.length > 0);
});
