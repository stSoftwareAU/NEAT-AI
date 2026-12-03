/**
 * Shadow (differential) parity for compaction — Issue #4196, stage 1.
 *
 * The TypeScript compaction in `src/compact/CompactCreature.ts` stays the
 * runtime default and the oracle for this test. Every recorded case in the
 * vendored NEAT-AI-core golden fixtures under `test/fixtures/compact-core/`
 * holds the answer that core's native `compact_creature` gave for a request
 * captured from the frozen TypeScript `buildSafeCompact` at NEAT-AI rev
 * 60d6b4e5. This test replays each request through the TypeScript code and
 * compares:
 *
 *   - the outcome: "changed" when TS returns a candidate whose structure
 *     differs from its input, otherwise "noOp", against core's `outcome`;
 *   - the structure of the resulting creature against `response.creature`:
 *     neurons keyed by uuid (type, squash, bias), synapses keyed by
 *     (fromUUID, toUUID, type) with an absent `type` read as "standard"
 *     (weight), and the input and output counts.
 *
 * Compared modes:
 *   - `safe` ↔ `Creature.compact(feedbackLoop)`;
 *   - `aggressive` ↔ `Creature.compactVariants(feedbackLoop).aggressive`.
 *
 * Not compared, because there is no public TypeScript equivalent here:
 *   - `postPrune` and `traceDependent`, which are core-only entry points;
 *   - `malformed/*` and `refused/*`, which are wire-decoding cases. The adapter
 *     test elsewhere covers their decoding.
 *
 * Not comparable: `aggressive/explicit_threshold_and_frozen_synapse`, because
 * the TypeScript API cannot take a `weightThreshold` or `frozenSynapses` list.
 *
 * Divergences from core are pinned in `KNOWN_DIVERGENCES`. Each mode's test
 * asserts that the observed mismatch set equals the pinned set exactly, and
 * that each known case shows exactly its pinned diff lines and no others, so
 * closing a divergence, opening a new one, or widening a known one turns the
 * test red. Do not change
 * production code to remove a divergence here; update the pinned set instead.
 */
import { assert, assertEquals } from "@std/assert";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";

type Mode = "safe" | "aggressive";

interface GoldenCase {
  name: string;
  note: string;
  request: {
    creature: CreatureExport;
    feedbackLoop?: boolean;
    mode: string;
    weightThreshold?: number;
    frozenSynapses?: unknown[];
    traceDependent?: unknown;
  };
  requestText: string;
  response: {
    ok: boolean;
    outcome?: "changed" | "noOp";
    creature?: CreatureExport;
    oldNeurons?: number;
    provenance?: unknown;
    steps?: unknown[];
    failure?: unknown;
  };
}

const FIXTURE_DIR = new URL("../fixtures/compact-core/", import.meta.url);
const COMPACT_FIXTURE = new URL("compact_wasm_parity.json", FIXTURE_DIR);
const UNUSED_FIXTURE = new URL("compact_unused_wasm_parity.json", FIXTURE_DIR);

/** Positive control: the number of cases each mode must actually compare. */
const EXPECTED_COMPARED: Readonly<Record<Mode, number>> = {
  safe: 25,
  aggressive: 25,
};
const EXPECTED_SKIPPED = 44;
const EXPECTED_TOTAL = 94;

/** An accepted divergence: why it exists and the exact differences it may show. */
interface KnownDivergence {
  reason: string;
  /** The complete list of diff lines the case may produce, in order. Nothing else is accepted. */
  diffs: readonly string[];
}

const FOLD_PRECISION: KnownDivergence = {
  reason:
    "numeric only: core's folded LOGISTIC bias is 0.4053196370601654, about 2.0e-8 from the double-precision sigmoid 0.40531961697461105 that TS returns",
  diffs: [
    "neuron output-0: bias expected 0.4053196370601654, actual 0.40531961697461105",
  ],
};

const MERGE_SURPLUS: KnownDivergence = {
  reason:
    "core docs known divergence: core cleanup removes surplus constant const-d and keeps the larger MAXIMUM edge; TS keeps const-d",
  diffs: [
    "neuron const-d: only in actual (type constant, squash (none), bias 0.25)",
    "synapse const-d -> max-neuron [standard]: only in actual (weight 0.9)",
  ],
};

/**
 * Cases whose divergence from core is known and accepted for now. The map is
 * the complete observed mismatch set, and each entry pins the exact diff lines
 * the case may show. A case missing from it that starts to mismatch fails the
 * test, a listed case that stops mismatching fails it, and so does any listed
 * case whose differences are anything other than the pinned ones (a larger
 * wrong bias, a missing neuron, an extra synapse).
 */
const KNOWN_DIVERGENCES: Readonly<Record<string, KnownDivergence>> = {
  "safe/constant_transitive_fold": FOLD_PRECISION,
  "safe/constant_merge_surplus": MERGE_SURPLUS,
  "aggressive/constant_transitive_fold": FOLD_PRECISION,
  "aggressive/constant_merge_surplus": MERGE_SURPLUS,
};

/** Cases that are in the fixtures but cannot be replayed through the TS API. */
const NOT_COMPARABLE = new Map<string, string>([
  [
    "aggressive/explicit_threshold_and_frozen_synapse",
    "TS compactVariants() takes no weightThreshold or frozenSynapses list, so the request cannot be replayed",
  ],
]);

/** Whole groups with no public TypeScript equivalent in this test. */
const NO_TS_EQUIVALENT = new Map<string, string>([
  ["postPrune", "core-only post-prune entry point; no public TS equivalent"],
  [
    "traceDependent",
    "core-only trace-dependent entry point; no public TS equivalent",
  ],
  ["malformed", "wire-decoding failure; covered by the adapter test"],
  ["refused", "wire-decoding refusal; covered by the adapter test"],
]);

type Lane = { mode: Mode } | { skip: string };

function classify(c: GoldenCase): Lane {
  const notComparable = NOT_COMPARABLE.get(c.name);
  if (notComparable !== undefined) return { skip: notComparable };

  const group = c.name.split("/")[0];
  if (group === "safe" || group === "aggressive") {
    assertEquals(
      c.request.mode,
      group,
      `${c.name}: request.mode disagrees with the case group`,
    );
    return { mode: group };
  }

  const reason = NO_TS_EQUIVALENT.get(group);
  if (reason !== undefined) return { skip: reason };

  throw new Error(`unclassified golden case: ${c.name}`);
}

async function loadGoldenCases(): Promise<GoldenCase[]> {
  const compact = JSON.parse(
    await Deno.readTextFile(COMPACT_FIXTURE),
  ) as GoldenCase[];
  const unused = JSON.parse(
    await Deno.readTextFile(UNUSED_FIXTURE),
  ) as GoldenCase[];
  return [...compact, ...unused];
}

/** Numeric tolerance: relative to the larger magnitude, with an absolute floor of 1e-9. */
const TOLERANCE = 1e-9;

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b));
}

interface NeuronShape {
  type: string;
  squash: string;
  bias: number;
}

/** Order-free view of an export: neurons by uuid, synapses by (from, to, type). */
interface Shape {
  input: number;
  output: number;
  neurons: Map<string, NeuronShape>;
  synapses: Map<string, number>;
  problems: string[];
}

function shapeOf(creature: CreatureExport): Shape {
  const problems: string[] = [];

  const neurons = new Map<string, NeuronShape>();
  for (const neuron of creature.neurons) {
    if (neuron.uuid === undefined) {
      problems.push(`neuron without uuid (type ${neuron.type})`);
      continue;
    }
    if (neurons.has(neuron.uuid)) {
      problems.push(`duplicate neuron ${neuron.uuid}`);
    }
    neurons.set(neuron.uuid, {
      type: neuron.type,
      squash: neuron.squash ?? "(none)",
      bias: neuron.bias,
    });
  }

  const synapses = new Map<string, number>();
  for (const synapse of creature.synapses) {
    if (synapse.fromUUID === undefined || synapse.toUUID === undefined) {
      problems.push("synapse without fromUUID or toUUID");
      continue;
    }
    const key = `${synapse.fromUUID} -> ${synapse.toUUID} [${
      synapse.type ?? "standard"
    }]`;
    if (synapses.has(key)) problems.push(`duplicate synapse ${key}`);
    synapses.set(key, synapse.weight);
  }

  return {
    input: creature.input,
    output: creature.output,
    neurons,
    synapses,
    problems,
  };
}

/** Full value of a neuron present on one side only, so a pinned diff fixes its values too. */
function describeNeuron(n: NeuronShape): string {
  return `(type ${n.type}, squash ${n.squash}, bias ${n.bias})`;
}

/** Lines describing how `actual` differs from `expected`. Empty means equal. */
function diffShapes(expected: Shape, actual: Shape): string[] {
  const diffs: string[] = [];

  for (const p of expected.problems) diffs.push(`expected shape: ${p}`);
  for (const p of actual.problems) diffs.push(`actual shape: ${p}`);

  if (expected.input !== actual.input) {
    diffs.push(
      `input count: expected ${expected.input}, actual ${actual.input}`,
    );
  }
  if (expected.output !== actual.output) {
    diffs.push(
      `output count: expected ${expected.output}, actual ${actual.output}`,
    );
  }

  for (const [uuid, e] of expected.neurons) {
    const a = actual.neurons.get(uuid);
    if (a === undefined) {
      diffs.push(`neuron ${uuid}: only in expected ${describeNeuron(e)}`);
      continue;
    }
    if (e.type !== a.type) {
      diffs.push(`neuron ${uuid}: type expected ${e.type}, actual ${a.type}`);
    }
    if (e.squash !== a.squash) {
      diffs.push(
        `neuron ${uuid}: squash expected ${e.squash}, actual ${a.squash}`,
      );
    }
    if (!near(e.bias, a.bias)) {
      diffs.push(`neuron ${uuid}: bias expected ${e.bias}, actual ${a.bias}`);
    }
  }
  for (const [uuid, a] of actual.neurons) {
    if (!expected.neurons.has(uuid)) {
      diffs.push(`neuron ${uuid}: only in actual ${describeNeuron(a)}`);
    }
  }

  for (const [key, weight] of expected.synapses) {
    const other = actual.synapses.get(key);
    if (other === undefined) {
      diffs.push(`synapse ${key}: only in expected (weight ${weight})`);
      continue;
    }
    if (!near(weight, other)) {
      diffs.push(
        `synapse ${key}: weight expected ${weight}, actual ${other}`,
      );
    }
  }
  for (const [key, weight] of actual.synapses) {
    if (!expected.synapses.has(key)) {
      diffs.push(`synapse ${key}: only in actual (weight ${weight})`);
    }
  }

  return diffs;
}

/** Replays one request through the TypeScript API. Returns undefined for "nothing compacted". */
function runTs(
  mode: Mode,
  request: GoldenCase["request"],
): Creature | undefined {
  const feedbackLoop = request.feedbackLoop;
  assert(typeof feedbackLoop === "boolean", "feedbackLoop must be a boolean");

  // Clone so the fixture is never mutated and both modes start from the same input.
  const creature = Creature.fromJSON(structuredClone(request.creature));
  if (mode === "safe") return creature.compact(feedbackLoop);
  return creature.compactVariants(feedbackLoop).aggressive;
}

interface CaseResult {
  name: string;
  diffs: string[];
}

function compareCase(mode: Mode, c: GoldenCase): CaseResult {
  assert(c.response.ok, `${c.name}: a compared case must be ok`);
  const coreCreature = c.response.creature;
  assert(
    coreCreature !== undefined,
    `${c.name}: core response has no creature`,
  );

  const tsInput = shapeOf(
    Creature.fromJSON(structuredClone(c.request.creature)).exportJSON(),
  );
  const candidate = runTs(mode, c.request);
  const tsResult = candidate === undefined
    ? tsInput
    : shapeOf(candidate.exportJSON());

  const tsOutcome = candidate !== undefined &&
      diffShapes(tsInput, tsResult).length > 0
    ? "changed"
    : "noOp";

  const diffs: string[] = [];
  if (tsOutcome !== c.response.outcome) {
    diffs.push(`outcome: core ${c.response.outcome}, TS ${tsOutcome}`);
  }
  diffs.push(...diffShapes(shapeOf(coreCreature), tsResult));
  return { name: c.name, diffs };
}

async function observeMode(
  mode: Mode,
): Promise<{ compared: number; failing: CaseResult[] }> {
  let compared = 0;
  const failing: CaseResult[] = [];
  for (const c of await loadGoldenCases()) {
    const lane = classify(c);
    if ("skip" in lane || lane.mode !== mode) continue;
    compared++;
    const result = compareCase(mode, c);
    if (result.diffs.length > 0) failing.push(result);
  }
  return { compared, failing };
}

function parityMessage(
  mode: Mode,
  observed: CaseResult[],
  known: string[],
): string {
  const lines = [
    `${mode}: observed divergences differ from KNOWN_DIVERGENCES`,
    `known: ${known.join(", ") || "(none)"}`,
    `observed: ${observed.map((r) => r.name).join(", ") || "(none)"}`,
  ];
  for (const result of observed) {
    lines.push(`${result.name}:`);
    for (const diff of result.diffs) lines.push(`  - ${diff}`);
  }
  return lines.join("\n");
}

async function assertModeParity(mode: Mode): Promise<void> {
  const { compared, failing } = await observeMode(mode);
  assertEquals(
    compared,
    EXPECTED_COMPARED[mode],
    `${mode}: number of compared cases`,
  );

  const observed = failing.map((r) => r.name).sort();
  const known = Object.keys(KNOWN_DIVERGENCES)
    .filter((name) => name.startsWith(`${mode}/`))
    .sort();
  assertEquals(
    observed,
    known,
    parityMessage(mode, failing, known),
  );

  for (const result of failing) {
    assertEquals(
      result.diffs,
      [...KNOWN_DIVERGENCES[result.name].diffs],
      `${result.name}: differences beyond the pinned divergence (${
        KNOWN_DIVERGENCES[result.name].reason
      })`,
    );
  }
}

Deno.test("CoreCompactParity - safe mode mismatches equal KNOWN_DIVERGENCES", async () => {
  await assertModeParity("safe");
});

Deno.test("CoreCompactParity - aggressive mode mismatches equal KNOWN_DIVERGENCES", async () => {
  await assertModeParity("aggressive");
});

Deno.test("CoreCompactParity - every golden case is compared or skipped with a reason", async () => {
  const cases = await loadGoldenCases();
  const counts: Record<Mode, number> = { safe: 0, aggressive: 0 };
  let skipped = 0;
  for (const c of cases) {
    const lane = classify(c);
    if ("skip" in lane) {
      assert(lane.skip.length > 0, `${c.name}: skip needs a reason`);
      skipped++;
    } else {
      counts[lane.mode]++;
    }
  }
  assertEquals(cases.length, EXPECTED_TOTAL, "total golden cases");
  assertEquals(counts, EXPECTED_COMPARED, "compared cases per mode");
  assertEquals(skipped, EXPECTED_SKIPPED, "skipped cases");
});
