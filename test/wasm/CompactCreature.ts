/**
 * @module
 *
 * Issue #4196 — the TypeScript adapter over NEAT-AI-core's `compact_creature`.
 *
 * Most cases replay the native answers core recorded, so the adapter is
 * checked against what core really said rather than against what this file
 * believes it says. The fixture files cover safe, aggressive and postPrune
 * compaction, the malformed-request contract, the refused-creature path, and
 * the trace-dependent pass. The final case runs every recorded request through
 * the live released bundle. A missing compaction export is a test failure.
 */

import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { WasmError } from "@errors/WasmError.ts";
import {
  getCompactCreatureFn,
  initWasmActivation,
} from "@wasm/WasmModuleLoader.ts";
import {
  coreCompactCreature,
  type CoreCompactRequest,
} from "@wasm/WasmCompactCreature.ts";

await initWasmActivation();

/** One recorded native answer, as the fixture files store it. */
interface RecordedAnswer {
  ok: boolean;
  outcome?: string;
  creature?: CreatureExport;
  steps?: {
    rule: string;
    removedNeurons: string[];
    rescaledNeurons: number;
    synapsesBefore: number;
    synapsesAfter: number;
  }[];
  oldNeurons?: number;
  provenance?: { mode: string; sourceRevision: string; crateVersion?: string };
  unityConstant?: { uuid: string; slot: number };
  failure?: { malformed: boolean; reason: string; message: string };
}

/** One recorded case: the request core received and what it answered. */
interface RecordedCase {
  name: string;
  note: string;
  /**
   * Typed as a request for the adapter, but the malformed cases deliberately
   * carry keys core does not accept.
   */
  request: CoreCompactRequest;
  requestText: string;
  response: RecordedAnswer;
}

const FIXTURE_DIR = new URL("../fixtures/compact-core/", import.meta.url);

function loadCases(file: string): RecordedCase[] {
  return JSON.parse(
    Deno.readTextFileSync(new URL(file, FIXTURE_DIR)),
  ) as RecordedCase[];
}

const CASES: RecordedCase[] = [
  ...loadCases("compact_wasm_parity.json"),
  ...loadCases("compact_unused_wasm_parity.json"),
];

function caseNamed(name: string): RecordedCase {
  const found = CASES.find((recorded) => recorded.name === name);
  assert(found, `no recorded case named ${name}`);
  return found;
}

/** A deep copy, so a test can edit an answer without touching the fixture. */
function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * A `compact_creature` stand-in that answers one recorded case, after checking
 * the adapter sent exactly the request that case recorded.
 */
function answering(recorded: RecordedCase): (text: string) => string {
  return (text) => {
    assertEquals(
      JSON.parse(text),
      recorded.request,
      `${recorded.name}: the adapter must send the recorded request exactly`,
    );
    return JSON.stringify(recorded.response);
  };
}

// ---------------------------------------------------------------------------
// Golden replay: every recorded native answer, through the adapter.
// ---------------------------------------------------------------------------

for (const recorded of CASES) {
  // Compound result decoding has its own exact replay in CompactVariants.ts.
  if (String(recorded.request.mode) === "variants") continue;
  // Core's opt-in omitNoOpCreature (core Issue #1065) answers a noOp with no
  // creature. No NEAT-AI caller sends it, so the adapter rightly refuses that
  // answer. The live-bundle case below still replays these requests.
  if ((recorded.request as { omitNoOpCreature?: unknown }).omitNoOpCreature) {
    continue;
  }
  Deno.test(`coreCompactCreature replays ${recorded.name} as core answered it`, () => {
    const response = recorded.response;

    if (response.ok) {
      const result = coreCompactCreature(
        recorded.request,
        answering(recorded),
        null,
      );
      assert(result.ok, `${recorded.name} must come back as a compaction`);
      assertEquals(result.outcome, response.outcome);
      // Every field of every step, not just how many there were: a decoder
      // that dropped or mangled a step's rule or counts must turn this red.
      assertEquals(result.steps, response.steps);
      assertEquals(result.oldNeurons, response.oldNeurons);
      assertEquals(result.provenance.mode, response.provenance?.mode);
      assertEquals(
        result.provenance.sourceRevision,
        response.provenance?.sourceRevision,
      );
      assertEquals(
        result.provenance.crateVersion,
        response.provenance?.crateVersion,
      );
      // The whole compacted creature, not just its sizes. Recorded requests
      // must retain the canonical response metadata without changing structure.
      assertEquals(result.creature, response.creature);
      assertEquals(result.unityConstant, response.unityConstant);
      return;
    }

    const failure = response.failure;
    assert(failure, `${recorded.name} is neither a success nor a failure`);

    if (failure.malformed) {
      const thrown = assertThrows(
        () => coreCompactCreature(recorded.request, answering(recorded), null),
        WasmError,
        failure.message,
      );
      assertEquals(thrown.reason, "INVALID_REQUEST");
      return;
    }

    const refusal = coreCompactCreature(
      recorded.request,
      answering(recorded),
      null,
    );
    assertEquals(refusal, {
      ok: false,
      reason: failure.reason,
      message: failure.message,
    });
  });
}

// ---------------------------------------------------------------------------
// Fail closed when the bundle export is absent.
// ---------------------------------------------------------------------------

Deno.test("coreCompactCreature fails closed with MODULE_NOT_LOADED and the loader's cause", () => {
  const recorded = caseNamed("safe/complement_bypass");
  const thrown = assertThrows(
    () =>
      coreCompactCreature(recorded.request, null, new Error("bundle missing")),
    WasmError,
    "bundle missing",
  );
  assertEquals(thrown.reason, "MODULE_NOT_LOADED");
  assertStringIncludes(thrown.message, "no TypeScript fallback");
});

// ---------------------------------------------------------------------------
// Malformed answers are bridge faults. Each probe changes one field from a
// valid control answer, so only that field is what the adapter reacts to.
// ---------------------------------------------------------------------------

Deno.test("coreCompactCreature: the valid control answer passes before any probe", () => {
  const control = caseNamed("safe/complement_bypass");
  const result = coreCompactCreature(
    control.request,
    () => JSON.stringify(control.response),
    null,
  );
  assert(result.ok, "the control must be accepted");
  assertEquals(result.provenance.mode, "safe");
});

Deno.test("coreCompactCreature passes core's crateVersion through, and drops one that is not a string", () => {
  const control = caseNamed("safe/complement_bypass");
  const withVersion = copyOf(control.response);
  assert(withVersion.provenance, "the control must carry provenance");
  withVersion.provenance.crateVersion = "0.9.1";
  const versioned = coreCompactCreature(
    control.request,
    () => JSON.stringify(withVersion),
    null,
  );
  assert(versioned.ok, "a string crateVersion must be accepted");
  assertEquals(versioned.provenance.crateVersion, "0.9.1");

  const numeric = copyOf(control.response) as unknown as {
    provenance: Record<string, unknown>;
  };
  numeric.provenance.crateVersion = 7;
  const unversioned = coreCompactCreature(
    control.request,
    () => JSON.stringify(numeric),
    null,
  );
  assert(unversioned.ok, "a non-string crateVersion must not fail the answer");
  assertEquals(unversioned.provenance.crateVersion, undefined);
});

Deno.test("coreCompactCreature: a non-JSON answer throws INVALID_REQUEST", () => {
  const control = caseNamed("safe/complement_bypass");
  const thrown = assertThrows(
    () => coreCompactCreature(control.request, () => "not json", null),
    WasmError,
    "not JSON",
  );
  assertEquals(thrown.reason, "INVALID_REQUEST");
});

Deno.test("coreCompactCreature: an ok answer without a creature throws INVALID_REQUEST", () => {
  const control = caseNamed("safe/complement_bypass");
  const broken = copyOf(control.response);
  delete broken.creature;
  const thrown = assertThrows(
    () =>
      coreCompactCreature(
        control.request,
        () => JSON.stringify(broken),
        null,
      ),
    WasmError,
    "no creature",
  );
  assertEquals(thrown.reason, "INVALID_REQUEST");
});

Deno.test("coreCompactCreature: an outcome other than changed or noOp throws INVALID_REQUEST", () => {
  const control = caseNamed("safe/complement_bypass");
  const broken = copyOf(control.response);
  broken.outcome = "partial";
  const thrown = assertThrows(
    () =>
      coreCompactCreature(
        control.request,
        () => JSON.stringify(broken),
        null,
      ),
    WasmError,
    "partial",
  );
  assertEquals(thrown.reason, "INVALID_REQUEST");
});

Deno.test("coreCompactCreature: an answer in a different mode than requested throws INVALID_REQUEST", () => {
  const control = caseNamed("safe/complement_bypass");
  const broken = copyOf(control.response);
  assert(broken.provenance, "the control must carry provenance");
  broken.provenance.mode = "aggressive";
  const thrown = assertThrows(
    () =>
      coreCompactCreature(
        control.request,
        () => JSON.stringify(broken),
        null,
      ),
    WasmError,
    "aggressive",
  );
  assertEquals(thrown.reason, "INVALID_REQUEST");
});

// ---------------------------------------------------------------------------
// The request creature is read, never written.
// ---------------------------------------------------------------------------

Deno.test("coreCompactCreature: never mutates the creature it was given", () => {
  const recorded = caseNamed("safe/complement_bypass");
  const creature = copyOf(recorded.request.creature);
  const snapshot = copyOf(creature);
  const result = coreCompactCreature(
    { ...recorded.request, creature },
    answering(recorded),
    null,
  );
  assert(result.ok, "the recorded compaction must be accepted");
  assert(result.creature !== creature, "the result must be a new export");
  assertEquals(creature, snapshot);
});

// ---------------------------------------------------------------------------
// Metadata core does not model is carried back onto the survivors.
// ---------------------------------------------------------------------------

Deno.test("coreCompactCreature: restores neuron and creature tags core dropped", () => {
  const recorded = caseNamed("safe/complement_bypass");
  const request = copyOf(recorded.request);
  const answer = copyOf(recorded.response);
  assert(answer.creature, "the recorded compaction must carry a creature");

  const survivorUUIDs = new Set(answer.creature.neurons.map((n) => n.uuid));
  const requestNeuron = request.creature.neurons.find(
    (n) => n.uuid !== undefined && survivorUUIDs.has(n.uuid),
  );
  assert(requestNeuron, "a neuron must survive into the recorded answer");
  const survivorUUID = requestNeuron.uuid;

  const neuronTags = [{ name: "role", value: "survivor" }];
  const creatureTags = [{ name: "approach", value: "discovery" }];
  requestNeuron.tags = neuronTags;
  request.creature.tags = creatureTags;

  const answered = answer.creature.neurons.find(
    (n) => n.uuid === survivorUUID,
  );
  assert(answered, "the survivor must be present in the answer");
  assertEquals(answered.tags, undefined, "core must not have sent the tags");

  const result = coreCompactCreature(
    request,
    () => JSON.stringify(answer),
    null,
  );
  assert(result.ok, "the recorded compaction must be accepted");

  const restored = result.creature.neurons.find(
    (n) => n.uuid === survivorUUID,
  );
  assertEquals(restored?.tags, neuronTags);
  assertEquals(result.creature.tags, creatureTags);
});

Deno.test("coreCompactCreature preserves tags merged by core alongside carried tags", () => {
  const recorded = caseNamed("safe/complement_bypass");
  const request = copyOf(recorded.request);
  const answer = copyOf(recorded.response);
  assert(answer.creature);
  const survivor = answer.creature.neurons.find((n) =>
    request.creature.neurons.some((original) => original.uuid === n.uuid)
  );
  assert(survivor);
  const original = request.creature.neurons.find((n) =>
    n.uuid === survivor.uuid
  );
  assert(original);
  const carried = { name: "source", value: "original" };
  const merged = { name: "source", value: "folded" };
  original.tags = [carried];
  survivor.tags = [carried, merged];
  const result = coreCompactCreature(
    request,
    () => JSON.stringify(answer),
    null,
  );
  assert(result.ok);
  assertEquals(
    result.creature.neurons.find((n) => n.uuid === survivor.uuid)?.tags,
    [carried, merged],
  );
});

// ---------------------------------------------------------------------------
// Live bundle parity: the real export answers every recorded request as core's
// native path did. The released pin must provide the compaction export.
// ---------------------------------------------------------------------------

/** Drop the crate version, which the recorded answers do not carry. */
function dropCrateVersion(answer: Record<string, unknown>): void {
  const provenance = answer.provenance as Record<string, unknown> | undefined;
  if (provenance) delete provenance.crateVersion;
  for (const mode of ["safe", "aggressive"]) {
    const nested = answer[mode];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      dropCrateVersion(nested as Record<string, unknown>);
    }
  }
}

/**
 * Structure must match exactly; numbers match within 1e-9 relative, so a float
 * that moved in the last place is not a failure and a changed count is.
 */
function assertSameAnswer(
  actual: unknown,
  expected: unknown,
  path: string,
): void {
  if (typeof expected === "number") {
    assertEquals(typeof actual, "number", `${path}: expected a number`);
    const got = actual as number;
    const scale = Math.max(Math.abs(expected), Math.abs(got));
    assert(
      Math.abs(got - expected) <= 1e-9 * scale,
      `${path}: ${got} differs from ${expected} beyond 1e-9 relative`,
    );
    return;
  }
  if (Array.isArray(expected)) {
    assert(Array.isArray(actual), `${path}: expected an array`);
    assertEquals(actual.length, expected.length, `${path}: array length`);
    expected.forEach((entry, i) =>
      assertSameAnswer(actual[i], entry, `${path}[${i}]`)
    );
    return;
  }
  if (typeof expected === "object" && expected !== null) {
    assert(
      typeof actual === "object" && actual !== null,
      `${path}: expected an object`,
    );
    const actualRecord = actual as Record<string, unknown>;
    const expectedRecord = expected as Record<string, unknown>;
    assertEquals(
      Object.keys(actualRecord).sort(),
      Object.keys(expectedRecord).sort(),
      `${path}: keys`,
    );
    for (const key of Object.keys(expectedRecord)) {
      assertSameAnswer(
        actualRecord[key],
        expectedRecord[key],
        `${path}.${key}`,
      );
    }
    return;
  }
  assertEquals(actual, expected, path);
}

const liveCompact = getCompactCreatureFn();

Deno.test({
  name: "live bundle answers every recorded request as core's native path did",
  fn: () => {
    assert(
      liveCompact,
      "the pinned released bundle must export compact_creature",
    );
    for (const recorded of CASES) {
      const actual = JSON.parse(liveCompact(recorded.requestText)) as Record<
        string,
        unknown
      >;
      const expected = JSON.parse(JSON.stringify(recorded.response)) as Record<
        string,
        unknown
      >;
      dropCrateVersion(actual);
      dropCrateVersion(expected);
      assertSameAnswer(actual, expected, recorded.name);
    }
  },
});
