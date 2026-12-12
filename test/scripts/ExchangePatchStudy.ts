/**
 * The exchange-patch study harness (Issue #3910).
 *
 * The harness reports how small a UUID-keyed patch is, so its arithmetic is
 * tested rather than trusted: the patch must rebuild the target exactly, array
 * order must survive, a patch must refuse the wrong base, malformed exports must
 * be named, the size limit must hold, and the git figure must be bytes a receiver
 * holding the base really receives.
 *
 * The fixtures are hand-built. Expected patch contents are worked out by hand
 * in the comments beside them, not computed from the implementation.
 */

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { join } from "@std/path";
import {
  applyExchange,
  canonicalJson,
  diffExchange,
  gitFetchBytes,
  type PairReport,
  studyDirectory,
} from "../../scripts/lib/exchangePatchStudy.ts";

/**
 * Base export. Neurons a, b are inputs; h1..h4 hidden; out the output.
 * Synapse `b -> out` exists twice, once per IF role (positive and negative).
 */
const BASE_DOC = {
  semanticVersion: "4.0.0",
  forwardOnly: true,
  input: 2,
  output: 1,
  tags: ["alpha"],
  legacyNote: "remove me",
  neurons: [
    { uuid: "a", type: "input", bias: 0 },
    { uuid: "b", type: "input", bias: 0 },
    { uuid: "h1", type: "hidden", bias: 0.1 },
    { uuid: "h2", type: "hidden", bias: 0.2 },
    { uuid: "h3", type: "hidden", bias: 0.3 },
    { uuid: "h4", type: "hidden", bias: 0.4 },
    { uuid: "out", type: "output", bias: 0 },
  ],
  synapses: [
    { fromUUID: "a", toUUID: "h1", weight: 0.5 },
    { fromUUID: "h1", toUUID: "out", weight: 0.2 },
    { fromUUID: "h3", toUUID: "out", weight: 0.4 },
    { fromUUID: "h4", toUUID: "out", weight: 0.9 },
    { fromUUID: "b", toUUID: "out", type: "positive", weight: 0.3 },
    { fromUUID: "b", toUUID: "out", type: "negative", weight: 0.6 },
  ],
};

/**
 * Target export, changed from base as follows:
 * - neuron `h2` removed;
 * - neuron `hNew` inserted in the middle (after `h1`);
 * - neuron `h3` bias 0.3 -> 0.35;
 * - neuron `h4` moved from after `h3` to before `h1`;
 * - synapse `a -> h1` weight 0.5 -> 0.55;
 * - synapse `h3 -> out` removed;
 * - synapse `b -> h1` added;
 * - synapse `b -> out` negative weight 0.6 -> 0.65, positive unchanged;
 * - top-level `legacyNote` removed; `tags` changed.
 */
const TARGET_DOC = {
  semanticVersion: "4.0.0",
  forwardOnly: true,
  input: 2,
  output: 1,
  tags: ["alpha", "beta"],
  neurons: [
    { uuid: "a", type: "input", bias: 0 },
    { uuid: "b", type: "input", bias: 0 },
    { uuid: "h4", type: "hidden", bias: 0.4 },
    { uuid: "h1", type: "hidden", bias: 0.1 },
    { uuid: "hNew", type: "hidden", bias: 0.05 },
    { uuid: "h3", type: "hidden", bias: 0.35 },
    { uuid: "out", type: "output", bias: 0 },
  ],
  synapses: [
    { fromUUID: "a", toUUID: "h1", weight: 0.55 },
    { fromUUID: "h1", toUUID: "out", weight: 0.2 },
    { fromUUID: "b", toUUID: "h1", weight: 0.1 },
    { fromUUID: "h4", toUUID: "out", weight: 0.9 },
    { fromUUID: "b", toUUID: "out", type: "positive", weight: 0.3 },
    { fromUUID: "b", toUUID: "out", type: "negative", weight: 0.65 },
  ],
};

const BASE = JSON.stringify(BASE_DOC);
const TARGET = JSON.stringify(TARGET_DOC);

Deno.test("exchange patch — diff then apply rebuilds the target exactly", async () => {
  const patch = await diffExchange(BASE, TARGET);
  const rebuilt = await applyExchange(BASE, patch);
  assertEquals(canonicalJson(rebuilt), canonicalJson(JSON.parse(TARGET)));
  // Array order is load-bearing, so it is checked on its own as well.
  assertEquals(
    (rebuilt.neurons as { uuid: string }[]).map((n) => n.uuid),
    TARGET_DOC.neurons.map((n) => n.uuid),
  );
});

Deno.test("exchange patch — the neuron and synapse patch contents are the expected ones", async () => {
  const patch = await diffExchange(BASE, TARGET);

  // `h2` is the only base neuron absent from target.
  assertEquals(patch.neurons.removed, ["h2"]);
  // In base order the surviving neurons are a b h1 h3 h4 out; in target order
  // they are a b h4 h1 h3 out. The longest run that keeps its place is
  // a b h1 h3 out, so only h4 is outside it. Of the run, h3 changed its bias,
  // so h3 is placed too. Placed neurons, in target order, are h4 (moved, after
  // b), hNew (new, after h1) and h3 (changed, after hNew).
  assertEquals(
    patch.neurons.placed.map((
      p,
    ) => [(p.value as { uuid: string }).uuid, p.after]),
    [["h4", "b"], ["hNew", "h1"], ["h3", "hNew"]],
  );

  // `h3 -> out` is the only base synapse absent from target.
  assertEquals(patch.synapses.removed, [["h3", "out", null]]);
  // Every surviving synapse keeps its order. Placed synapses are a -> h1
  // (changed weight, first), b -> h1 (new, after h1 -> out) and b -> out
  // negative (changed weight, after b -> out positive).
  assertEquals(
    patch.synapses.placed.map((p) => p.after),
    [null, ["h1", "out", null], ["b", "out", "positive"]],
  );
  assertEquals(
    patch.synapses.placed.map((p) => (p.value as { weight: number }).weight),
    [0.55, 0.1, 0.65],
  );

  assertEquals(patch.neurons.placed.length, 3);
  assertEquals(patch.synapses.placed.length, 3);
});

Deno.test("exchange patch — top-level changes are recorded by key", async () => {
  const patch = await diffExchange(BASE, TARGET);
  assertEquals(patch.top, { tags: ["alpha", "beta"] });
  assertEquals(patch.topRemoved, ["legacyNote"]);
});

Deno.test("exchange patch — identical base and target give an empty patch", async () => {
  const patch = await diffExchange(BASE, BASE);
  assertEquals(patch.neurons.removed, []);
  assertEquals(patch.neurons.placed, []);
  assertEquals(patch.synapses.removed, []);
  assertEquals(patch.synapses.placed, []);
  assertEquals(patch.top, {});
  assertEquals(patch.topRemoved, []);
  assertEquals(
    canonicalJson(await applyExchange(BASE, patch)),
    canonicalJson(BASE_DOC),
  );
});

Deno.test("exchange patch — applying to a drifted base is refused by checksum", async () => {
  const patch = await diffExchange(BASE, TARGET);
  const drifted = JSON.stringify({
    ...BASE_DOC,
    synapses: BASE_DOC.synapses.map((s, i) =>
      i === 0 ? { ...s, weight: 0.51 } : s
    ),
  });
  const error = await assertRejects(
    () => applyExchange(drifted, patch),
    Error,
    "base checksum mismatch",
  );
  assertStringIncludes(error.message, patch.baseSha256);

  // Control: the same patch applies to the base it was made against.
  const rebuilt = await applyExchange(BASE, patch);
  assertEquals(canonicalJson(rebuilt), canonicalJson(JSON.parse(TARGET)));
});

Deno.test("exchange patch — a target without a neurons array is named and refused", async () => {
  const withoutNeurons = JSON.stringify({ ...TARGET_DOC, neurons: undefined });
  const error = await assertRejects(
    () => diffExchange(BASE, withoutNeurons),
    Error,
    "neurons",
  );
  assertStringIncludes(error.message, "target");

  // Control: a valid target is accepted.
  const patch = await diffExchange(BASE, TARGET);
  assertEquals(typeof patch.targetSha256, "string");
});

Deno.test("exchange patch — a duplicate synapse identity in base is named and refused", async () => {
  const duplicated = JSON.stringify({
    ...BASE_DOC,
    synapses: [...BASE_DOC.synapses, {
      fromUUID: "a",
      toUUID: "h1",
      weight: 0.9,
    }],
  });
  const error = await assertRejects(
    () => diffExchange(duplicated, TARGET),
    Error,
    '["a","h1",null]',
  );
  assertStringIncludes(error.message, "base");
});

Deno.test("study directory — pairs follow file-name order, not creation order", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exchange-patch-test-" });
  try {
    // Created c, a, b; published oldest first by name: a, b, c.
    await Deno.writeTextFile(
      join(dir, "c.json"),
      JSON.stringify({ ...TARGET_DOC, tags: ["gamma"] }),
    );
    await Deno.writeTextFile(join(dir, "a.json"), BASE);
    await Deno.writeTextFile(join(dir, "b.json"), TARGET);

    const study = await studyDirectory(dir, { gitDelta: false });
    assertEquals(study.pairs.length, 2);
    assertEquals(study.pairs[0].base, "a.json");
    assertEquals(study.pairs[0].target, "b.json");
    assertEquals(study.pairs[1].base, "b.json");
    assertEquals(study.pairs[1].target, "c.json");
    assertEquals(study.summary.pairCount, 2);
    assertEquals(study.summary.reconstructedAll, true);
    assertEquals(study.summary.medianGitFetchBytes, null);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("study directory — fewer than two exports is refused", async () => {
  const dir = await Deno.makeTempDir({ prefix: "exchange-patch-test-" });
  try {
    await Deno.writeTextFile(join(dir, "only.json"), BASE);
    await assertRejects(
      () => studyDirectory(dir, { gitDelta: false }),
      Error,
      "need at least 2",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

/** Park-Miller minimal standard generator: deterministic from its seed. */
function weightsFrom(seed: number, count: number): number[] {
  let state = seed;
  return Array.from({ length: count }, () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  });
}

const NEURON_COUNT = 100;
const SYNAPSE_COUNT = 3000;

/** The first `count` neuron pairs in lexical order, each once. */
function synapsePairs(count: number): [number, number][] {
  const pairs: [number, number][] = [];
  for (let i = 0; i < NEURON_COUNT; i++) {
    for (let j = i + 1; j < NEURON_COUNT; j++) {
      if (pairs.length === count) return pairs;
      pairs.push([i, j]);
    }
  }
  return pairs;
}

function uuidOf(index: number): string {
  return `n-${String(index).padStart(3, "0")}`;
}

function bigExport(weights: number[]): string {
  const neurons = Array.from({ length: NEURON_COUNT }, (_, i) => ({
    uuid: uuidOf(i),
    type: "hidden",
    bias: 0,
  }));
  const synapses = synapsePairs(weights.length).map(([from, to], k) => ({
    fromUUID: uuidOf(from),
    toUUID: uuidOf(to),
    weight: weights[k],
  }));
  return JSON.stringify({
    semanticVersion: "4.0.0",
    forwardOnly: true,
    neurons,
    synapses,
    tags: [],
  });
}

async function studyOnePair(base: string, target: string): Promise<PairReport> {
  const dir = await Deno.makeTempDir({ prefix: "exchange-patch-test-" });
  try {
    await Deno.writeTextFile(join(dir, "a.json"), base);
    await Deno.writeTextFile(join(dir, "b.json"), target);
    const study = await studyDirectory(dir, { gitDelta: true });
    return study.pairs[0];
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("git fetch — one changed weight costs far less than the whole export, and all weights cost far more", async () => {
  const baseWeights = weightsFrom(42, SYNAPSE_COUNT);
  const base = bigExport(baseWeights);

  const oneChanged = baseWeights.map((w, k) => k === 1500 ? w + 0.5 : w);
  const one = await studyOnePair(base, bigExport(oneChanged));
  assert(one.reconstructsExactly);
  assert(one.gitFetchBytes !== null);
  assert(
    one.gitFetchBytes < one.fullGzipBytes / 10,
    `one-weight git fetch ${one.gitFetchBytes} should be under a tenth of ` +
      `the full gzip ${one.fullGzipBytes}`,
  );

  const allChanged = weightsFrom(7, SYNAPSE_COUNT);
  const all = await studyOnePair(base, bigExport(allChanged));
  assert(all.reconstructsExactly);
  assert(all.gitFetchBytes !== null);
  assert(
    all.gitFetchBytes > 10 * one.gitFetchBytes,
    `all-weight git fetch ${all.gitFetchBytes} should be much larger than ` +
      `the one-weight delta ${one.gitFetchBytes}`,
  );
});

Deno.test("git fetch — a receiver holding the base is sent a delta when the export grows and when it shrinks", async () => {
  const baseWeights = weightsFrom(42, SYNAPSE_COUNT);
  const extra = weightsFrom(99, 400);
  const small = bigExport(baseWeights);
  // 400 synapses appended: the target is larger than the base.
  const grown = bigExport([...baseWeights, ...extra]);
  // And the reverse pair: the target is smaller than the base.
  assert(grown.length > small.length);

  const growing = await studyOnePair(small, grown);
  const shrinking = await studyOnePair(grown, small);
  assert(growing.reconstructsExactly && shrinking.reconstructsExactly);
  assert(growing.gitFetchBytes !== null && shrinking.gitFetchBytes !== null);

  // Whole-target cost would be about fullGzipBytes. A receiver holding the base
  // is sent only the difference: 400 appended synapses, or their removal.
  assert(
    growing.gitFetchBytes < growing.fullGzipBytes / 4,
    `growing fetch ${growing.gitFetchBytes} should be well under a quarter of ` +
      `the full gzip ${growing.fullGzipBytes}`,
  );
  assert(
    shrinking.gitFetchBytes < shrinking.fullGzipBytes / 10,
    `shrinking fetch ${shrinking.gitFetchBytes} should be under a tenth of ` +
      `the full gzip ${shrinking.fullGzipBytes}`,
  );
});

Deno.test("git fetch — identical base and target is a few hundred bytes of commit and tree", async () => {
  const bytes = new TextEncoder().encode(bigExport(weightsFrom(5, 500)));
  // The target is a new commit holding the same blob: no blob is sent.
  const sent = await gitFetchBytes(bytes, bytes);
  assert(sent > 0 && sent < 2000, `identical fetch sent ${sent} bytes`);
});

async function dirWithExports(
  files: Record<string, string | Uint8Array>,
): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix: "exchange-patch-test-" });
  await Promise.all(
    Object.entries(files).map(([name, content]) =>
      Deno.writeFile(
        join(dir, name),
        typeof content === "string"
          ? new TextEncoder().encode(content)
          : content,
      )
    ),
  );
  return dir;
}

Deno.test("study directory — exports at the byte limit are accepted, one byte over is refused", async () => {
  const encoder = new TextEncoder();
  const limitBytes = Math.max(
    encoder.encode(BASE).byteLength,
    encoder.encode(TARGET).byteLength,
  );

  const dir = await dirWithExports({ "a.json": BASE, "b.json": TARGET });
  try {
    const study = await studyDirectory(dir, {
      gitDelta: false,
      maxExportBytes: limitBytes,
    });
    assertEquals(study.pairs.length, 1);
    assertEquals(study.summary.reconstructedAll, true);

    await assertRejects(
      () =>
        studyDirectory(dir, {
          gitDelta: false,
          maxExportBytes: limitBytes - 1,
        }),
      Error,
      "larger than the",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("study directory — an oversized first export is refused and named", async () => {
  const oversized = JSON.stringify({ ...BASE_DOC, tags: ["x".repeat(5000)] });
  const dir = await dirWithExports({ "a.json": oversized, "b.json": TARGET });
  try {
    const error = await assertRejects(
      () => studyDirectory(dir, { gitDelta: false, maxExportBytes: 2000 }),
      Error,
      "a.json",
    );
    assertStringIncludes(error.message, "2000-byte limit");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("study directory — an oversized later export is refused and named", async () => {
  const oversized = JSON.stringify({ ...BASE_DOC, tags: ["x".repeat(5000)] });
  const dir = await dirWithExports({
    "a.json": BASE,
    "b.json": TARGET,
    "c.json": oversized,
  });
  try {
    const error = await assertRejects(
      () => studyDirectory(dir, { gitDelta: false, maxExportBytes: 2000 }),
      Error,
      "c.json",
    );
    assertStringIncludes(error.message, "2000-byte limit");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("study directory — a non-positive byte limit is refused", async () => {
  const dir = await dirWithExports({ "a.json": BASE, "b.json": TARGET });
  try {
    await assertRejects(
      () => studyDirectory(dir, { gitDelta: false, maxExportBytes: 0 }),
      Error,
      "maxExportBytes",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
