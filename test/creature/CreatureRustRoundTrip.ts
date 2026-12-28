/**
 * Both languages load and save a creature alike (Issue #4452).
 *
 * NEAT-AI-core's `Creature` is the type the steps of Issue #4449 move onto. It
 * is a second implementation of `Creature.fromJSON` and `exportJSON` until the
 * TypeScript package is retired, so this holds the two to the same bytes for
 * every creature under `test/`, and to the same refusal for what neither takes.
 *
 * The few deliberate differences are listed at the top of core's
 * `creature_load.rs`.
 */

import { assert, assertEquals } from "@std/assert";
import { walk } from "@std/fs";
import { Creature } from "@creature";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { initWasmActivation } from "@wasm/mod.ts";

await initWasmActivation();
const { creature_round_trip: creatureRoundTrip } = await import(
  "../../wasm_activation/pkg/wasm_activation.js"
);

type Json = Record<string, unknown>;
type Mode = { validate: boolean; trace: boolean };
type Found = { name: string; text: string };

/** The saved text, or the rule the creature was refused for. */
type Answer = { saved: string } | {
  refused: { class: string; reason: string; message: string };
};

const MODES: Mode[] = [
  { validate: false, trace: false },
  { validate: true, trace: false },
  { validate: false, trace: true },
];

/** Creatures under `test/` when this was written. Fewer means a lost fixture. */
const FIXTURE_FLOOR = 350;

function typeScriptAnswer(text: string, mode: Mode): Answer {
  try {
    const creature = Creature.fromJSON(JSON.parse(text), mode.validate);
    const json = mode.trace ? creature.traceJSON() : creature.exportJSON();
    return { saved: JSON.stringify(json) };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const reason = "reason" in error ? String(error.reason) : "";
    return { refused: { class: error.name, reason, message: error.message } };
  }
}

function rustAnswer(text: string, mode: Mode): Answer {
  const answer = creatureRoundTrip(
    `{"creature":${text},"options":${JSON.stringify(mode)}}`,
  );
  // Cut out, not parsed: parsing would hide a number written differently.
  const saved = /^\{"ok":true,"creature":(.*),"report":\{[^{}]*\}\}$/s
    .exec(answer);
  if (saved) return { saved: saved[1] };
  const { failure } = JSON.parse(answer);
  assert(!failure.malformed, failure.message);
  return {
    refused: {
      class: failure.class,
      reason: failure.reason,
      message: failure.message,
    },
  };
}

/** Every creature in `value`, however deep the file holds it. */
function* creaturesIn(value: unknown, name: string): Generator<Found> {
  if (typeof value !== "object" || value === null) return;
  const json = value as Json;
  if ("input" in json && (Array.isArray(json.neurons) || json.nodes)) {
    nameNeurons(json);
    yield { name, text: JSON.stringify(json) };
    return;
  }
  for (const [key, child] of Object.entries(json)) {
    yield* creaturesIn(child, `${name}/${key}`);
  }
}

/**
 * Name the neurons of a file older than UUIDs. TypeScript draws a random UUID
 * for each, so without this no two loads agree, in either language.
 */
function nameNeurons(json: Json) {
  const neurons = (json.nodes ?? json.neurons) as Json[];
  for (const [index, neuron] of neurons.entries()) {
    if (neuron.type === "output" || neuron.type === "input") continue;
    if (neuron.uuid === undefined && neuron.id === undefined) {
      neuron.uuid = `unnamed-${index}`;
    }
  }
}

async function fixtures(): Promise<Found[]> {
  const root = new URL("../", import.meta.url);
  const paths = await Array.fromAsync(
    walk(root, { exts: [".json"], includeDirs: false }),
    (entry) => entry.path,
  );
  const files = await Promise.all(
    paths.sort().map(async (path) => ({
      name: path.slice(root.pathname.length),
      text: await Deno.readTextFile(path),
    })),
  );
  return files.flatMap(({ name, text }) => [
    ...creaturesIn(JSON.parse(text), name),
  ]);
}

Deno.test("every fixture creature loads and saves to the same bytes in both languages", async () => {
  const found = await fixtures();
  assert(found.length >= FIXTURE_FLOOR, `only ${found.length} creatures found`);
  let saved = 0;
  for (const { name, text } of found) {
    for (const mode of MODES) {
      const answer = rustAnswer(text, mode);
      assertEquals(
        answer,
        typeScriptAnswer(text, mode),
        `${name} ${JSON.stringify(mode)}`,
      );
      if ("saved" in answer) saved++;
    }
  }
  assert(saved >= FIXTURE_FLOOR, `only ${saved} were saved`);
});

const SOUND: CreatureExport = {
  semanticVersion: "4.0.0",
  forwardOnly: true,
  input: 2,
  output: 1,
  neurons: [
    { type: "hidden", uuid: "a", bias: 0.1, squash: "TANH", frozen: true },
    { type: "hidden", uuid: "b", bias: 0.2, squash: "TANH" },
    { type: "output", uuid: "output-0", bias: 0, squash: "IDENTITY" },
  ],
  synapses: [
    { weight: 0.5, fromUUID: "input-0", toUUID: "a", frozen: true },
    { weight: 0.5, fromUUID: "input-1", toUUID: "b" },
    { weight: 0.5, fromUUID: "a", toUUID: "b" },
    { weight: 0.5, fromUUID: "b", toUUID: "output-0" },
  ],
  tags: [{ name: "score", value: "0.5" }],
};

/** What breaks a rule, and the reason both languages give. */
const BROKEN: [string, string, (creature: Json, rows: Json[][]) => void][] = [
  ["a bias that is text", "INVALID_NEURON_BIAS", (_, [neurons]) => {
    neurons[0].bias = "1";
  }],
  ["a weight that is null", "INVALID_SYNAPSE_WEIGHT", (_, [, synapses]) => {
    synapses[0].weight = null;
  }],
  ["a synapse running backwards", "INVALID_CONNECTION", (_, [, synapses]) => {
    synapses[2].fromUUID = "b";
    synapses[2].toUUID = "a";
  }],
  ["a synapse from nowhere", "", (_, [, synapses]) => {
    synapses[0].fromUUID = "ghost";
  }],
  [
    "an index past the end",
    "INVALID_SYNAPSE_REFERENCE",
    (_, [, synapses]) => {
      delete synapses[0].fromUUID;
      synapses[0].from = 99;
    },
  ],
  ["no inputs", "OTHER", (creature) => creature.input = 0],
  ["a creature uuid that is a path", "OTHER", (creature) => {
    creature.uuid = "../../etc/passwd";
  }],
  [
    "a hidden neuron nothing hears",
    "NO_OUTWARD_CONNECTIONS",
    (creature, [neurons, synapses]) => {
      creature.forwardOnly = false;
      neurons.unshift({ type: "hidden", uuid: "c", bias: 0, squash: "TANH" });
      synapses.push({ weight: 1, fromUUID: "input-0", toUUID: "c" });
    },
  ],
  [
    "a hidden neuron that hears nothing",
    "NO_INWARD_CONNECTIONS",
    (creature, [neurons, synapses]) => {
      creature.forwardOnly = false;
      neurons.unshift({ type: "hidden", uuid: "c", bias: 0, squash: "TANH" });
      synapses.push({ weight: 1, fromUUID: "c", toUUID: "b" });
    },
  ],
  ["an IF with no roles", "IF_CONDITIONS", (creature, [neurons]) => {
    creature.forwardOnly = false;
    neurons[1].squash = "IF";
  }],
];

for (const [name, reason, breakIt] of BROKEN) {
  Deno.test(`both languages refuse ${name}, for the same reason`, () => {
    const creature = structuredClone(SOUND) as unknown as Json;
    breakIt(creature, [
      creature.neurons as Json[],
      creature.synapses as Json[],
    ]);
    const text = JSON.stringify(creature);
    const mode = { validate: true, trace: false };
    const answer = rustAnswer(text, mode);
    assertEquals(answer, typeScriptAnswer(text, mode));
    assert("refused" in answer, "the creature was accepted");
    assertEquals(answer.refused.reason, reason);
  });
}
