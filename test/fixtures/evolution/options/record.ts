/**
 * Writes `cases.json` from what `createNeatConfig` answers (Issue #4494).
 *
 *   deno run -A test/fixtures/evolution/options/record.ts
 *
 * The file in the repository comes from the TypeScript parsers, which are gone.
 * This now writes what Rust answers: use it to see a change, and keep the file.
 */
import {
  CASES,
  HOST,
  type Outcome,
  type Plain,
  resolve,
} from "../../../evolution/EvolveOptions.ts";
import { initWasmActivation } from "@wasm/mod.ts";
import { COMBINATIONS } from "./combinations.ts";

const js = (value: string): Plain => ({ $js: value });

const WRONG = [
  null,
  "",
  "words",
  " 2 ",
  "0x10",
  js("NaN"),
  js("undefined"),
  true,
  {},
];
const NUMBERS = [-1e9, -1, js("-0"), 0, 0.5, 1, 1.5, 2, 1e9];
const FLAGS = [null, js("undefined"), true, false, 0, 1, "", "no"];
const TEXTS = [null, js("undefined"), "", "words", " in spaces "];

/** The settings with no value of their own until somebody gives one. */
const UNSET: Record<string, Plain[]> = {
  creatureStore: TEXTS,
  experimentStore: TEXTS,
  traceStore: TEXTS,
  discoveryBaseDirectory: TEXTS,
  discoveryCacheDir: TEXTS,
  discoveryFailureCacheDir: TEXTS,
  discoverySuccessCacheDir: TEXTS,
  discoveryTimeOutMinutes: [...WRONG, ...NUMBERS],
  "rustScorer.strict": [js("undefined"), true, false],
};

/** `{a: {b: value}}` for `a.b`. */
function nested(path: string, value: Plain): Record<string, Plain> {
  return path.split(".").reduceRight<Plain>(
    (inner, key) => ({ [key]: inner }),
    value,
  ) as Record<string, Plain>;
}

/** What `outcome` holds that `usual` does not: only `path`'s value, if it can. */
function told(
  path: string,
  outcome: Outcome,
  usual: Record<string, Plain>,
): Plain {
  if ("error" in outcome) return { ...outcome };
  const changes = Object.fromEntries(
    Object.entries(outcome.config).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(usual[key])
    ),
  );
  const changed = Object.keys(changes);
  const same = changed.length === 0;
  if (outcome.warnings.length > 0) {
    return { changes, warnings: outcome.warnings };
  }
  if (same) return "as usual";
  return changed.length === 1 && changed[0] === path
    ? { is: changes[path] }
    : { changes };
}

/** The limits that the answers to `path` name, and the numbers beside them. */
function limits(path: string): number[] {
  const text = [-1e9, 1e9, 0, js("NaN")]
    .map((value) => resolve(nested(path, value)))
    .map((outcome) => "error" in outcome ? outcome.error : "")
    .join("\n");
  const named =
    /(?:between|at least|at most|greater than|less than|and) (-?[\d.]+(?:e[-+]\d+)?)(?= |,|$)/gm;
  const found = new Set([...text.matchAll(named)].map(([, n]) => Number(n)));
  return [...found].filter(Number.isFinite).flatMap((limit) => {
    const step = Math.max(Math.abs(limit) * 1e-9, 1e-13);
    return [limit - step, limit, limit + step, limit + 1];
  });
}

function valuesFor(path: string, usual: Plain): Plain[] {
  switch (typeof usual) {
    case "number":
      return [...WRONG, ...NUMBERS, ...limits(path)];
    case "boolean":
      return FLAGS;
    case "string":
      return TEXTS;
    default:
      return [];
  }
}

// The test shards load every file under `test/`, this one too.
if (import.meta.main) {
  await initWasmActivation();
  Object.defineProperty(navigator, "hardwareConcurrency", {
    value: HOST.cores,
  });

  const nothing = resolve({});
  if ("error" in nothing) throw new Error(nothing.error);
  const usual = nothing.config;

  const singles: [string, [Plain, Plain][]][] = [];
  const asked = Object.entries(usual)
    // The strategy itself is the host's.
    .filter(([path]) => path !== "selection")
    .map(([path, value]): [string, Plain[]] => [path, valuesFor(path, value)])
    .concat(Object.entries(UNSET));
  for (const [path, values] of asked) {
    const seen = new Map(values.map((value) => [JSON.stringify(value), value]));
    if (seen.size === 0) continue;
    singles.push([
      path,
      [...seen.values()].map((value) => [
        value,
        told(path, resolve(nested(path, value)), usual),
      ]),
    ]);
  }

  const combinations = COMBINATIONS.map(({ name, options, env = {} }) => ({
    name,
    options,
    env,
    answer: told("", resolve(options, env), usual),
  }));

  const line = (value: unknown) => JSON.stringify(value);
  const lines = [
    "{",
    `  "host": ${line(HOST)},`,
    `  "usual": {`,
    Object.entries(usual).map(([k, v]) => `    ${line(k)}: ${line(v)}`)
      .join(",\n"),
    "  },",
    `  "singles": {`,
    singles.map(([path, rows]) =>
      `    ${line(path)}: [\n` +
      rows.map((row) => `      ${line(row)}`).join(",\n") + "\n    ]"
    ).join(",\n"),
    "  },",
    `  "combinations": [`,
    combinations.map((one) => `    ${line(one)}`).join(",\n"),
    "  ]",
    "}",
    "",
  ];
  Deno.writeTextFileSync(CASES, lines.join("\n"));
  console.log(singles.flatMap(([, rows]) => rows).length, "singles");
  console.log(combinations.length, "combinations");
}
