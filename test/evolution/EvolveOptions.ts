/**
 * What `createNeatConfig` makes of evolution options, in plain JSON
 * (Issue #4494). `record.ts` writes the answers down and
 * `neat-ai/tests/evolve_options.rs` holds Rust to them.
 */
import { createNeatConfig } from "@config/NeatConfig.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import type { Logger } from "@utils/Logger.ts";
import { getLogger, setLogger } from "@utils/Logger.ts";
import { fromFileUrl } from "@std/path/from-file-url";

export const CASES = fromFileUrl(
  new URL("../fixtures/evolution/options/cases.json", import.meta.url),
);

/** What the machine and the random source give, the same for every case. */
export const HOST = { cores: 6, draws: [0.7, 0.25] };

/** A value JSON has no word for is written `{"$js": "NaN"}`. */
export type Plain =
  | null
  | boolean
  | number
  | string
  | Plain[]
  | { [key: string]: Plain };

export type Outcome =
  | { config: Record<string, Plain>; warnings: string[] }
  | { error: string; code?: string };

/** The options that hold objects of the host's, which JSON cannot carry. */
const HELD_BY_THE_HOST = new Set([
  "creatures",
  "CRISPRs",
  "logger",
  "mutation",
  "onTrainingEvent",
  "rng",
  "selection",
]);

/** `{"$js": …}` back to the value it stands for. */
export function fromPlain(value: Plain): unknown {
  if (Array.isArray(value)) return value.map(fromPlain);
  if (value === null || typeof value !== "object") return value;
  switch (value.$js) {
    case undefined:
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, fromPlain(item)]),
      );
    case "undefined":
      return undefined;
    default:
      return Number(value.$js);
  }
}

/** Resolves `options`, with the settings one level deep under dotted names. */
export function resolve(
  options: Record<string, Plain>,
  env: Record<string, string> = {},
): Outcome {
  const warnings: string[] = [];
  const quiet = () => {};
  const logger: Logger = {
    debug: quiet,
    info: quiet,
    warn: (message: unknown) => warnings.push(String(message)),
    error: quiet,
  } as Logger;
  const before = getLogger();
  setLogger(logger);
  const draws = [...HOST.draws];
  try {
    const config = createNeatConfig(
      {
        ...(fromPlain(options) as NeatOptionsInput),
        rng: { random: () => draws.shift()! } as NeatOptionsInput["rng"],
        logger,
      },
      { get: (name: string) => env[name] },
    );
    const plain = JSON.parse(JSON.stringify(config));
    plain.selection = config.selection.name;
    return { config: flatten(plain), warnings };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error instanceof ConfigurationError
      ? { error: error.message, code: error.reason }
      : { error: error.message };
  } finally {
    setLogger(before);
  }
}

function flatten(
  settings: Record<string, Plain>,
  prefix = "",
): Record<string, Plain> {
  const flat: Record<string, Plain> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (!prefix && key !== "selection" && HELD_BY_THE_HOST.has(key)) continue;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      Object.assign(flat, flatten(value, `${prefix}${key}.`));
    } else {
      flat[prefix + key] = value;
    }
  }
  return flat;
}
