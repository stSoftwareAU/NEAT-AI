/**
 * Issue #4306: the weight/bias magnitude-overflow warning is logged once per
 * run, and says what it does.
 *
 * A lineage whose cached max or total |weight/bias| passes
 * Number.MAX_SAFE_INTEGER overflowed on every creature it scored, so the line
 * repeated hundreds of times in production. The warning also said "Clamping
 * to", which implied the weights were being clamped. Only the cached max/total
 * statistics are capped; the weights and biases are unchanged and the magnitude
 * penalty still charges each one.
 *
 * The once-per-run flag is module state. Deno runs each test file in its own
 * isolate, so this file's flag starts clear, and every assertion sits in one
 * test so the order is fixed.
 *
 * @module
 */

import { assert, assertEquals } from "@std/assert";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import { Creature } from "@creature";
import { calculate } from "@architecture/Score.ts";
import { getLogger, type Logger, setLogger } from "@utils/Logger.ts";

// Each weight is below Number.MAX_SAFE_INTEGER, but the total of the two is
// above it: the production shape from Issue #4306.
const OVERFLOW_WEIGHT = 8986517513291761;

type LoggedCall = { level: string; args: unknown[] };

function captureLogs(run: () => void): LoggedCall[] {
  const calls: LoggedCall[] = [];
  const testLogger: Logger = {
    debug: () => {},
    info: (...args: unknown[]) => calls.push({ level: "info", args }),
    warn: (...args: unknown[]) => calls.push({ level: "warn", args }),
    error: (...args: unknown[]) => calls.push({ level: "error", args }),
  };
  const previous = getLogger();
  setLogger(testLogger);
  try {
    run();
  } finally {
    setLogger(previous);
  }
  return calls;
}

/** Two inputs feeding one IDENTITY output, both synapses overflowing. */
function makeOverflowingCreature(uuid: string): Creature {
  const json: CreatureExport = {
    input: 2,
    output: 1,
    neurons: [
      { type: "output", uuid: "output-0", squash: "IDENTITY", bias: 0 },
    ],
    synapses: [
      { fromUUID: "input-0", toUUID: "output-0", weight: OVERFLOW_WEIGHT },
      { fromUUID: "input-1", toUUID: "output-0", weight: OVERFLOW_WEIGHT },
    ],
  };
  const creature = Creature.fromJSON(json);
  creature.uuid = uuid;
  creature.invalidateScoreCache();
  return creature;
}

Deno.test(
  "Issue #4306: overflow warning is logged once per run and leaves weights unchanged",
  () => {
    const first = makeOverflowingCreature(
      "00000000-0000-4000-8000-000000004306",
    );
    const second = makeOverflowingCreature(
      "00000000-0000-4000-8000-000000004307",
    );

    let firstScore = NaN;
    let secondScore = NaN;
    let repeatScore = NaN;
    const calls = captureLogs(() => {
      firstScore = calculate(first, 0.1, 0.000_000_1);
      secondScore = calculate(second, 0.1, 0.000_000_1);
      // The first creature again, with its score cache cleared: it overflows
      // once more, but the warning must not repeat.
      first.invalidateScoreCache();
      repeatScore = calculate(first, 0.1, 0.000_000_1);
    });

    const overflowWarns = calls.filter((c) =>
      c.level === "warn" &&
      c.args.some((a) =>
        typeof a === "string" && a.includes("magnitude overflow")
      )
    );
    assertEquals(
      overflowWarns.length,
      1,
      `Expected exactly one "magnitude overflow" warn across three scores; ` +
        `got ${overflowWarns.length}: ${JSON.stringify(calls)}`,
    );

    const text = overflowWarns[0].args
      .filter((a) => typeof a === "string")
      .join(" ");
    assert(
      text.includes("unchanged"),
      `Overflow warning must say the weights are unchanged. Got: ${text}`,
    );
    assert(
      text.includes("once per run"),
      `Overflow warning must say it is logged once per run. Got: ${text}`,
    );
    assert(
      !text.includes("Clamping to"),
      `Overflow warning must not say "Clamping to". Got: ${text}`,
    );

    // Only the cached statistics are capped; the weights stay as loaded.
    for (const creature of [first, second]) {
      for (const synapse of creature.synapses) {
        assertEquals(
          synapse.weight,
          OVERFLOW_WEIGHT,
          `Synapse weight must be unchanged by scoring; ` +
            `creature ${creature.uuid}`,
        );
      }
    }

    assert(
      Number.isFinite(firstScore),
      `First score must be finite; got ${firstScore}`,
    );
    assert(
      Number.isFinite(secondScore),
      `Second score must be finite; got ${secondScore}`,
    );
    assert(
      Number.isFinite(repeatScore),
      `Repeat score must be finite; got ${repeatScore}`,
    );
  },
);
