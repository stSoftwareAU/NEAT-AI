/**
 * The settings of an evolution run. Every default, limit and rule is in Rust
 * (`neat-ai/src/options/`, listed in `docs/EVOLVE_OPTIONS.md`). What is left
 * here is what only this process holds: the environment, the random source, the
 * logger and the creatures.
 */

import type { NeatArguments } from "@config/NeatArguments.ts";
import type { NeatOptionsInput } from "@config/NeatOptions.ts";
import { getGlobalDebug } from "@globalAccessors";
import { Activations } from "@methods/activations/Activations.ts";
import { Selection } from "@methods/Selection.ts";
import { Mutation } from "@neat/Mutation.ts";
import { createConsoleLogger, getLogger, setLogger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import {
  createSeededRng,
  createUnseededRng,
  type RandomNumberGenerator,
  setRandomNumberGenerator,
} from "@utils/RandomNumberGenerator.ts";
import {
  DISCOVERY_HEAP_SIZE_ENV,
  type EnvReader,
} from "@workers/WorkerHeapBudget.ts";
import { rustScorerVariables } from "../score/RustScorerBridge.ts";

/** Every setting of a run, checked. Nothing may change it afterwards. */
export type NeatConfig = Readonly<NeatArguments>;

/** The settings that are objects of this process, which Rust never sees. */
type Held =
  | "creatures"
  | "CRISPRs"
  | "logger"
  | "mutation"
  | "onTrainingEvent"
  | "rng"
  | "selection";

interface Resolved {
  config: Omit<NeatArguments, Held> & { selection: keyof typeof Selection };
  warnings: string[];
}

/** The variables with which a machine tells discovery how much memory it has. */
const MEMORY_VARIABLES = [
  DISCOVERY_HEAP_SIZE_ENV,
  "DISCOVERY_WORKER_ENVELOPE_MB",
  "DISCOVERY_PER_WORKER_HEAP_CAP_MB",
  "DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB",
];

/**
 * Creates a validated NEAT configuration from user options.
 *
 * @param options - Partial configuration options from the user
 * @param env - Reader for the memory that the machine gives discovery
 *   (`DISCOVERY_*`). Tests give their own, so that they never change the
 *   environment they share.
 * @returns A frozen, validated NEAT configuration object
 * @throws {ConfigurationError} for the first option that cannot be used.
 */
export function createNeatConfig(
  options: NeatOptionsInput,
  env: EnvReader = Deno.env,
): NeatConfig {
  const {
    creatures,
    CRISPRs,
    logger,
    logLevel,
    mutation,
    onTrainingEvent,
    rng: ownRng,
    selection,
    ...settings
  } = options;
  const asked = toPlain(settings);
  const rng = ownRng ?? createRng(asked);
  setRandomNumberGenerator(rng);

  const { config, warnings } = callNeatAi<Resolved>("options.resolve", {
    options: selection
      ? { ...asked, selection: String(selection.name) }
      : asked,
    cores: Math.max(1, navigator.hardwareConcurrency ?? 1),
    env: { ...memoryVariables(env), ...rustScorerVariables() },
    debug: getGlobalDebug(),
    // One for the way parents are chosen, when it is not given, and one for
    // `globalBreedingRate`.
    draws: selection ? [rng.random()] : [rng.random(), rng.random()],
  });
  for (const warning of warnings) getLogger().warn(warning);

  const { allowedSquashes, squashWeights, fixedOutputSquash } =
    config.squashBudget;
  Activations.setSquashBudget(allowedSquashes, squashWeights);
  Activations.setFixedOutputSquash(fixedOutputSquash);

  const ready = {
    ...config,
    creatures: creatures || [],
    CRISPRs: CRISPRs || [],
    logger: logger || createConsoleLogger(logLevel ?? "info"),
    mutation: [...(mutation || Mutation.FFW)],
    onTrainingEvent,
    rng,
    selection: selection || Selection[config.selection],
  };
  setLogger(ready.logger);
  return Object.freeze(ready);
}

/**
 * What every setting is when nobody asks for anything else and the machine says
 * nothing. The settings that depend on it are those of one core.
 */
export function usualConfig(): Resolved["config"] {
  usual ??= callNeatAi<Resolved>("options.resolve", {
    options: {},
    cores: 1,
    env: {},
    debug: false,
    draws: [0, 0],
  }).config;
  return usual;
}
let usual: Resolved["config"] | undefined;

function createRng(asked: Record<string, unknown>): RandomNumberGenerator {
  const { seed } = callNeatAi<{ seed: number | null }>("options.seed", {
    options: asked,
  });
  return seed === null ? createUnseededRng() : createSeededRng(seed);
}

function memoryVariables(env: EnvReader): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of MEMORY_VARIABLES) {
    try {
      const value = env.get(name);
      if (value !== undefined) found[name] = value;
    } catch {
      // Without permission to read it, the variable says nothing.
    }
  }
  return found;
}

/**
 * `settings` for a library that reads JSON: `{"$js": "NaN"}` and the like stand
 * for what JSON has no word for, so that Rust can refuse them by name.
 */
function toPlain(settings: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).map(([name, value]) => [name, plain(value)]),
  );
}

function plain(value: unknown): unknown {
  switch (typeof value) {
    case "boolean":
    case "string":
      return value;
    case "number":
      if (Object.is(value, -0)) return { $js: "-0" };
      return Number.isFinite(value) ? value : { $js: String(value) };
    case "object":
      if (value === null) return null;
      return Array.isArray(value) ? Array.from(value, plain) : toPlain(value);
    default:
      return { $js: typeof value };
  }
}
