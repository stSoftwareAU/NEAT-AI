/**
 * Cohort-mode benchmark for the external `rust_scorer` binary (Issue #4222).
 *
 * Compares the scorer's ordinary directory mode against its `--cohort` mode
 * (NEAT-AI-scorer#683) on synthetic NEAT-AI populations. Each shape writes a
 * directory of `<uuid>.json` creatures, scores it once per mode per repeat, and
 * reports whether both modes agree: the same key set, bit-identical `error` and
 * `score` per creature, and the same ranking by error. It does not assert these;
 * a parity mismatch is recorded in the output and never fails the run.
 *
 * Shapes:
 * - `near-clone` — one incumbent plus variants that each change one random
 *   synapse weight. Models local mutation and Discovery candidates.
 * - `diverse` — creatures of the same topology from different seeds, so every
 *   weight differs. Models an unrelated population.
 * - `mixed` — half near-clones of one incumbent, half diverse. Models a bred
 *   population.
 * - `recurrent` — the near-clone set, each creature with a self-loop on the
 *   first hidden neuron (forward-only off).
 * - `large-near-clone` / `large-diverse` — the near-clone and diverse shapes at
 *   the large width.
 *
 * Equal wall budget: after the timed repeats, both modes share one wall budget
 * (COHORT_BENCH_BUDGET_MS per mode). The bench keeps scoring the same cohort,
 * always running whichever mode has used less of its budget, until both have
 * used it all. The report gives the completed runs and elapsed time for each
 * mode, and creatures scored per hour.
 *
 * Confirmed improvements: the first creature written is the incumbent (the
 * original parent in the near-clone, mixed and recurrent shapes). A confirmed
 * improvement is any other creature whose full-corpus error (no sampling, so the
 * ordinary full-corpus confirmation) is strictly below the incumbent's. The
 * count is taken from each mode's own output. Confirmed improvements per hour
 * for a mode is that count times its equal-budget runs per hour.
 *
 * Usage:
 *   deno run -A bench/RustScorerCohort.ts [/path/to/rust_scorer] [--out file.jsonl]
 *
 * The binary falls back to the `NEAT_AI_RUST_SCORER_BINARY_PATH` environment
 * variable when no path is given. Overrides: COHORT_BENCH_WIDTH (48),
 * COHORT_BENCH_LARGE_WIDTH (256), COHORT_BENCH_RECORDS (4096),
 * COHORT_BENCH_SIZE (64), COHORT_BENCH_REPEATS (3), COHORT_BENCH_SHAPES (comma
 * list of shape names), COHORT_BENCH_BUDGET_MS (5000, the wall budget each
 * mode gets). `NEAT_SCORER_GPU` (default `off`) sets the scorer's backend for
 * both modes. COHORT_BENCH_DIRECTORY_GPU overrides it for directory mode only,
 * so a GPU host can compare directory mode on the GPU (`auto` or `on`) with
 * cohort mode, which the scorer runs on the CPU only.
 *
 * Timings are indicative only: the host is shared, so expect noise between
 * runs. The parity fields are the reliable output. Large shapes write roughly
 * 5 MB per creature to a temporary directory, which is removed afterwards.
 *
 * @module
 */
import { Creature } from "@creature";
import { CreatureUtil } from "@architecture/CreatureUtils.ts";
import { makeDataDir } from "@architecture/DataSet.ts";
import type { DataRecordInterface } from "@architecture/DataSet.ts";
import type { CreatureInternal } from "@architecture/CreatureInterfaces.ts";
import { join, resolve } from "@std/path";

/** A topology spec: neurons and synapses, ready for `Creature.fromJSON`. */
interface Spec {
  neurons: CreatureInternal["neurons"];
  synapses: CreatureInternal["synapses"];
}

/** `near`: incumbent plus variants; `diverse`: unrelated seeds; `mixed`: both. */
type Kind = "near" | "diverse" | "mixed";

interface ShapeDef {
  name: string;
  kind: Kind;
  large: boolean;
  recurrent: boolean;
}

interface ScorerEntry {
  error: number;
  score: number;
}

type ScorerOutput = Record<string, ScorerEntry>;

interface RunResult {
  ms: number;
  out: ScorerOutput;
  cohortLine: string;
}

interface Config {
  binary: string;
  budgetMs: number;
  cohortGpu: string;
  directoryGpu: string;
  width: number;
  largeWidth: number;
  records: number;
  size: number;
  repeats: number;
}

interface ShapeReport {
  shape: string;
  creatures: number;
  records: number;
  width: number;
  neuronsPerCreature: number;
  synapsesPerCreature: number;
  writeMs: number;
  directoryMs: number[];
  cohortMs: number[];
  directoryMedianMs: number;
  cohortMedianMs: number;
  cohortOverDirectory: number;
  cohortStatus: string;
  cohortStderr: string;
  bitIdentical: boolean;
  orderIdentical: boolean;
  maxAbsErrorDiff: number;
  budgetMs: number;
  directoryBudgetRuns: number;
  directoryBudgetElapsedMs: number;
  cohortBudgetRuns: number;
  cohortBudgetElapsedMs: number;
  directoryCreaturesPerHour: number;
  cohortCreaturesPerHour: number;
  incumbentError: number;
  directoryImprovementsPerCohort: number;
  cohortImprovementsPerCohort: number;
  directoryConfirmedImprovementsPerHour: number;
  cohortConfirmedImprovementsPerHour: number;
  directoryBackend: string;
  cohortBackend: string;
  scorerBinary: string;
}

/** Completed runs of one mode inside its share of the equal wall budget. */
interface BudgetTally {
  runs: number;
  elapsedMs: number;
  lastOut: ScorerOutput;
}

const HOUR_MS = 3_600_000;

const INPUTS = 32;
const OUTPUTS = 2;
const PARTITION_BREAK = 1024;
const SEED_DATA = 20260823;
const SEED_INCUMBENT = 1;
const SEED_VARIANT = 2000;
const SEED_DIVERSE = 100000;
const SELF_LOOP_WEIGHT = 0.2;

const SHAPES: ShapeDef[] = [
  { name: "near-clone", kind: "near", large: false, recurrent: false },
  { name: "diverse", kind: "diverse", large: false, recurrent: false },
  { name: "mixed", kind: "mixed", large: false, recurrent: false },
  { name: "recurrent", kind: "near", large: false, recurrent: true },
  { name: "large-near-clone", kind: "near", large: true, recurrent: false },
  { name: "large-diverse", kind: "diverse", large: true, recurrent: false },
];

/** Mulberry32: a small seeded generator returning values in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function uniform(rand: () => number, low: number, high: number): number {
  return low + (high - low) * rand();
}

function envInt(name: string, fallback: number): number {
  const raw = Deno.env.get(name);
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, was: ${raw}`);
  }
  return value;
}

/**
 * Resolve the scorer binary: the first argument, else the environment
 * variable. Fails loud when neither names an existing file.
 */
function resolveBinary(fromArgs: string | undefined): string {
  const fromEnv = Deno.env.get("NEAT_AI_RUST_SCORER_BINARY_PATH")?.trim();
  for (const candidate of [fromArgs, fromEnv]) {
    if (!candidate) continue;
    try {
      if (Deno.statSync(candidate).isFile) return resolve(candidate);
    } catch {
      // Not a path to a file — try the next candidate.
    }
  }
  throw new Error(
    "no rust_scorer binary: pass the path as the first argument or set " +
      `NEAT_AI_RUST_SCORER_BINARY_PATH (tried: ${
        [fromArgs, fromEnv].filter(Boolean).join(", ") || "nothing"
      })`,
  );
}

function parseCli(args: string[]): { binary?: string; out?: string } {
  const parsed: { binary?: string; out?: string } = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--out") {
      const value = args[++i];
      if (!value) throw new Error("--out needs a file path");
      parsed.out = value;
    } else if (!arg.startsWith("--") && parsed.binary === undefined) {
      parsed.binary = arg;
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }
  return parsed;
}

function selectShapes(raw: string | undefined): ShapeDef[] {
  if (!raw || raw.trim() === "") return SHAPES;
  const wanted = raw.split(",").map((s) => s.trim()).filter((s) => s !== "");
  const unknown = wanted.filter((name) => !SHAPES.some((s) => s.name === name));
  if (unknown.length > 0) {
    throw new Error(
      `COHORT_BENCH_SHAPES has unknown shape(s): ${unknown.join(", ")}; ` +
        `valid: ${SHAPES.map((s) => s.name).join(", ")}`,
    );
  }
  const selected = SHAPES.filter((s) => wanted.includes(s.name));
  if (selected.length === 0) {
    throw new Error("COHORT_BENCH_SHAPES selects no shapes");
  }
  return selected;
}

/**
 * Dense topology: inputs -> layer 1 (W) -> layer 2 (W) -> outputs. Hidden
 * squashes alternate LOGISTIC/TANH; outputs are LOGISTIC.
 */
function buildSpec(width: number, rand: () => number): Spec {
  const neurons: CreatureInternal["neurons"] = [];
  const synapses: CreatureInternal["synapses"] = [];
  const layers: number[][] = [[], []];
  let index = INPUTS;
  let hidden = 0;
  for (const layer of layers) {
    for (let n = 0; n < width; n++) {
      neurons.push({
        type: "hidden",
        index,
        bias: uniform(rand, -0.1, 0.1),
        squash: hidden % 2 === 0 ? "LOGISTIC" : "TANH",
      });
      layer.push(index++);
      hidden++;
    }
  }
  const outputs: number[] = [];
  for (let o = 0; o < OUTPUTS; o++) {
    neurons.push({
      type: "output",
      index,
      bias: uniform(rand, -0.1, 0.1),
      squash: "LOGISTIC",
    });
    outputs.push(index++);
  }

  const inputIndexes = Array.from({ length: INPUTS }, (_, i) => i);
  const feeds: [number[], number[]][] = [
    [inputIndexes, layers[0]],
    [layers[0], layers[1]],
    [layers[1], outputs],
  ];
  for (const [from, to] of feeds) {
    for (const target of to) {
      for (const source of from) {
        synapses.push({
          from: source,
          to: target,
          weight: uniform(rand, -0.5, 0.5),
        });
      }
    }
  }
  return { neurons, synapses };
}

/** A copy of `base` with one random synapse weight moved by [-0.1, 0.1). */
function variantSpec(base: Spec, rand: () => number): Spec {
  const synapses = base.synapses.map((s) => ({ ...s }));
  const target = synapses[Math.floor(rand() * synapses.length)];
  target.weight += uniform(rand, -0.1, 0.1);
  return { neurons: base.neurons, synapses };
}

/** Build a creature from a spec, the way the fixtures do: fromJSON, then fix. */
function buildCreature(spec: Spec, recurrent: boolean): Creature {
  const creature = Creature.fromJSON({
    neurons: structuredClone(spec.neurons),
    synapses: structuredClone(spec.synapses),
    input: INPUTS,
    output: OUTPUTS,
  });
  creature.forwardOnly = !recurrent;
  if (recurrent) creature.connect(INPUTS, INPUTS, SELF_LOOP_WEIGHT);
  creature.fix();
  return creature;
}

function* population(
  def: ShapeDef,
  width: number,
  size: number,
): Generator<Creature> {
  const incumbent = buildSpec(width, mulberry32(SEED_INCUMBENT));
  const nearCount = def.kind === "near"
    ? size
    : def.kind === "mixed"
    ? Math.floor(size / 2)
    : 0;
  for (let k = 0; k < nearCount; k++) {
    const spec = k === 0
      ? incumbent
      : variantSpec(incumbent, mulberry32(SEED_VARIANT + k));
    yield buildCreature(spec, def.recurrent);
  }
  const diverseCount = def.kind === "diverse"
    ? size
    : def.kind === "mixed"
    ? size - nearCount
    : 0;
  for (let k = 0; k < diverseCount; k++) {
    const spec = buildSpec(width, mulberry32(SEED_DIVERSE + k));
    yield buildCreature(spec, def.recurrent);
  }
}

/** Write `<uuid>.json` for every creature; only the export and write are timed. */
async function writePopulation(
  dir: string,
  def: ShapeDef,
  width: number,
  size: number,
): Promise<
  {
    writeMs: number;
    count: number;
    neurons: number;
    synapses: number;
    incumbent: string;
  }
> {
  const stems = new Set<string>();
  let incumbent = "";
  let writeMs = 0;
  let neurons = 0;
  let synapses = 0;
  for (const creature of population(def, width, size)) {
    if (stems.size === 0) {
      neurons = creature.neurons.length;
      synapses = creature.synapses.length;
    }
    const start = performance.now();
    const stem = creature.uuid ?? CreatureUtil.makeUUID(creature);
    if (stems.has(stem)) {
      throw new Error(`duplicate creature stem in shape ${def.name}: ${stem}`);
    }
    if (stems.size === 0) incumbent = stem;
    stems.add(stem);
    // Sequential by design: timed runs and ordered writes must not overlap.
    // deno-lint-ignore no-await-in-loop
    await Deno.writeTextFile(
      join(dir, `${stem}.json`),
      JSON.stringify(creature.exportJSON()),
    );
    writeMs += performance.now() - start;
  }
  return { writeMs, count: stems.size, neurons, synapses, incumbent };
}

function buildRecords(count: number): DataRecordInterface[] {
  const rand = mulberry32(SEED_DATA);
  return Array.from({ length: count }, () => ({
    input: Float32Array.from({ length: INPUTS }, () => rand()),
    output: Float32Array.from({ length: OUTPUTS }, () => 0.05 + 0.9 * rand()),
  }));
}

/** Run the scorer once and time it. Non-zero exit or non-JSON stdout throws. */
async function runScorer(
  binary: string,
  creaturesDir: string,
  dataDir: string,
  cohort: boolean,
  gpu: string,
): Promise<RunResult> {
  const args = [
    "--cost",
    "MSE",
    ...(cohort ? ["--cohort"] : []),
    resolve(creaturesDir),
    resolve(dataDir),
  ];
  const start = performance.now();
  const output = await new Deno.Command(binary, {
    args,
    env: { NEAT_SCORER_GPU: gpu },
    stdout: "piped",
    stderr: "piped",
    stdin: "null",
  }).output();
  const ms = performance.now() - start;
  const stderr = new TextDecoder().decode(output.stderr);
  const label = `${binary} ${args.join(" ")}`;
  if (!output.success) {
    throw new Error(`rust_scorer exited ${output.code} (${label}):\n${stderr}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(output.stdout));
  } catch (error) {
    throw new Error(
      `rust_scorer stdout is not JSON (${label}): ${error}\n${stderr}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`rust_scorer stdout is not a JSON object (${label})`);
  }
  const cohortLine = stderr
    .split("\n")
    .filter((line) => line.startsWith("[cohort]"))
    .join(" | ");
  return { ms, out: parsed as ScorerOutput, cohortLine };
}

function cohortStatusOf(line: string): string {
  if (line.includes("fallback to directory mode")) return "fallback";
  if (line.startsWith("[cohort] hosted")) return "hosted";
  return "unknown";
}

function sortedKeys(out: ScorerOutput): string[] {
  return Object.keys(out).sort();
}

/** Stems ordered by error ascending, ties broken by stem. */
function rankOf(out: ScorerOutput): string[] {
  return Object.keys(out).sort((a, b) => {
    const byError = out[a].error - out[b].error;
    if (byError !== 0) return byError;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function parity(dir: ScorerOutput, cohort: ScorerOutput): {
  bitIdentical: boolean;
  orderIdentical: boolean;
  maxAbsErrorDiff: number;
} {
  const dirKeys = sortedKeys(dir);
  const cohortKeys = sortedKeys(cohort);
  const sameKeys = dirKeys.length === cohortKeys.length &&
    dirKeys.every((key, i) => key === cohortKeys[i]);

  let bitIdentical = sameKeys;
  let maxAbsErrorDiff = 0;
  for (const stem of dirKeys) {
    const d = dir[stem];
    const c = cohort[stem];
    if (!c) continue;
    if (!Object.is(d.error, c.error) || !Object.is(d.score, c.score)) {
      bitIdentical = false;
    }
    maxAbsErrorDiff = Math.max(maxAbsErrorDiff, Math.abs(d.error - c.error));
  }

  const dirRank = rankOf(dir);
  const cohortRank = rankOf(cohort);
  const orderIdentical = sameKeys &&
    dirRank.every((stem, i) => stem === cohortRank[i]);
  return { bitIdentical, orderIdentical, maxAbsErrorDiff };
}

/**
 * Confirmed improvements in one scorer output: creatures other than the
 * incumbent whose full-corpus error is strictly below the incumbent's.
 */
function improvementsOf(out: ScorerOutput, incumbent: string): number {
  const base = out[incumbent];
  if (!base) {
    throw new Error(`scorer output has no entry for incumbent ${incumbent}`);
  }
  return Object.entries(out).filter(([stem, entry]) =>
    stem !== incumbent && entry.error < base.error
  ).length;
}

/**
 * Score the same cohort repeatedly until each mode has used `budgetMs` of wall
 * time. The mode with less elapsed time always runs next, so the two modes
 * interleave and share the host's noise. A run that crosses the budget still
 * counts; rates divide by each mode's actual elapsed time.
 */
async function runEqualBudget(
  config: Config,
  creaturesDir: string,
  dataDir: string,
): Promise<{ directory: BudgetTally; cohort: BudgetTally }> {
  const directory: BudgetTally = { runs: 0, elapsedMs: 0, lastOut: {} };
  const cohort: BudgetTally = { runs: 0, elapsedMs: 0, lastOut: {} };
  while (
    directory.elapsedMs < config.budgetMs || cohort.elapsedMs < config.budgetMs
  ) {
    const useCohort = cohort.elapsedMs < directory.elapsedMs
      ? cohort.elapsedMs < config.budgetMs
      : directory.elapsedMs >= config.budgetMs;
    const tally = useCohort ? cohort : directory;
    // Sequential by design: timed runs must not overlap.
    // deno-lint-ignore no-await-in-loop
    const run = await runScorer(
      config.binary,
      creaturesDir,
      dataDir,
      useCohort,
      useCohort ? config.cohortGpu : config.directoryGpu,
    );
    tally.runs++;
    tally.elapsedMs += run.ms;
    tally.lastOut = run.out;
  }
  return { directory, cohort };
}

function perHour(count: number, elapsedMs: number): number {
  return elapsedMs > 0 ? count * HOUR_MS / elapsedMs : 0;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round(value: number, places: number): number {
  return Number(value.toFixed(places));
}

async function benchShape(
  def: ShapeDef,
  config: Config,
  dataDir: string,
): Promise<ShapeReport> {
  const width = def.large ? config.largeWidth : config.width;
  const creaturesDir = await Deno.makeTempDir({
    prefix: `rust-scorer-cohort-${def.name}-`,
  });
  try {
    const written = await writePopulation(
      creaturesDir,
      def,
      width,
      config.size,
    );
    const directoryMs: number[] = [];
    const cohortMs: number[] = [];
    const cohortStatuses = new Set<string>();
    let cohortStderr = "";
    let dirOut: ScorerOutput = {};
    let cohortOut: ScorerOutput = {};

    for (let r = 0; r < config.repeats; r++) {
      const order = r % 2 === 0 ? [false, true] : [true, false];
      for (const cohort of order) {
        // Sequential by design: timed runs and ordered writes must not overlap.
        // deno-lint-ignore no-await-in-loop
        const run = await runScorer(
          config.binary,
          creaturesDir,
          dataDir,
          cohort,
          cohort ? config.cohortGpu : config.directoryGpu,
        );
        if (cohort) {
          cohortMs.push(run.ms);
          cohortStatuses.add(cohortStatusOf(run.cohortLine));
          cohortStderr = run.cohortLine;
          cohortOut = run.out;
        } else {
          directoryMs.push(run.ms);
          dirOut = run.out;
        }
      }
    }

    const check = parity(dirOut, cohortOut);
    const budget = await runEqualBudget(config, creaturesDir, dataDir);
    const directoryImprovements = improvementsOf(
      budget.directory.lastOut,
      written.incumbent,
    );
    const cohortImprovements = improvementsOf(
      budget.cohort.lastOut,
      written.incumbent,
    );
    const directoryMedianMs = median(directoryMs);
    const cohortMedianMs = median(cohortMs);
    return {
      shape: def.name,
      creatures: written.count,
      records: config.records,
      width,
      neuronsPerCreature: written.neurons,
      synapsesPerCreature: written.synapses,
      writeMs: round(written.writeMs, 3),
      directoryMs: directoryMs.map((ms) => round(ms, 3)),
      cohortMs: cohortMs.map((ms) => round(ms, 3)),
      directoryMedianMs: round(directoryMedianMs, 3),
      cohortMedianMs: round(cohortMedianMs, 3),
      cohortOverDirectory: round(cohortMedianMs / directoryMedianMs, 4),
      cohortStatus: [...cohortStatuses].join("/"),
      cohortStderr,
      bitIdentical: check.bitIdentical,
      orderIdentical: check.orderIdentical,
      maxAbsErrorDiff: check.maxAbsErrorDiff,
      budgetMs: config.budgetMs,
      directoryBudgetRuns: budget.directory.runs,
      directoryBudgetElapsedMs: round(budget.directory.elapsedMs, 3),
      cohortBudgetRuns: budget.cohort.runs,
      cohortBudgetElapsedMs: round(budget.cohort.elapsedMs, 3),
      directoryCreaturesPerHour: round(
        perHour(
          budget.directory.runs * written.count,
          budget.directory.elapsedMs,
        ),
        0,
      ),
      cohortCreaturesPerHour: round(
        perHour(budget.cohort.runs * written.count, budget.cohort.elapsedMs),
        0,
      ),
      incumbentError: dirOut[written.incumbent]?.error ?? Number.NaN,
      directoryImprovementsPerCohort: directoryImprovements,
      cohortImprovementsPerCohort: cohortImprovements,
      directoryConfirmedImprovementsPerHour: round(
        perHour(
          budget.directory.runs * directoryImprovements,
          budget.directory.elapsedMs,
        ),
        0,
      ),
      cohortConfirmedImprovementsPerHour: round(
        perHour(
          budget.cohort.runs * cohortImprovements,
          budget.cohort.elapsedMs,
        ),
        0,
      ),
      directoryBackend: `NEAT_SCORER_GPU=${config.directoryGpu}`,
      cohortBackend: `NEAT_SCORER_GPU=${config.cohortGpu} (cohort is CPU only)`,
      scorerBinary: config.binary,
    };
  } finally {
    await Deno.remove(creaturesDir, { recursive: true });
  }
}

function formatTable(reports: ShapeReport[]): string {
  const header = [
    "shape",
    "creatures",
    "width",
    "dir ms",
    "cohort ms",
    "ratio",
    "status",
    "bit",
    "order",
    "max diff",
    "budget runs dir/coh",
    "improved/h dir",
    "improved/h coh",
  ];
  const rows = reports.map((r) => [
    r.shape,
    String(r.creatures),
    String(r.width),
    String(r.directoryMedianMs),
    String(r.cohortMedianMs),
    String(r.cohortOverDirectory),
    r.cohortStatus,
    String(r.bitIdentical),
    String(r.orderIdentical),
    String(r.maxAbsErrorDiff),
    `${r.directoryBudgetRuns}/${r.cohortBudgetRuns}`,
    String(r.directoryConfirmedImprovementsPerHour),
    String(r.cohortConfirmedImprovementsPerHour),
  ]);
  const all = [header, ...rows];
  const widths = header.map((_, c) =>
    Math.max(...all.map((row) => row[c].length))
  );
  return all
    .map((row) => row.map((cell, c) => cell.padEnd(widths[c])).join("  "))
    .join("\n");
}

async function main(): Promise<void> {
  const cli = parseCli(Deno.args);
  const cohortGpu = Deno.env.get("NEAT_SCORER_GPU")?.trim() || "off";
  const config: Config = {
    binary: resolveBinary(cli.binary),
    budgetMs: envInt("COHORT_BENCH_BUDGET_MS", 5000),
    cohortGpu,
    directoryGpu: Deno.env.get("COHORT_BENCH_DIRECTORY_GPU")?.trim() ||
      cohortGpu,
    width: envInt("COHORT_BENCH_WIDTH", 48),
    largeWidth: envInt("COHORT_BENCH_LARGE_WIDTH", 256),
    records: envInt("COHORT_BENCH_RECORDS", 4096),
    size: envInt("COHORT_BENCH_SIZE", 64),
    repeats: envInt("COHORT_BENCH_REPEATS", 3),
  };
  const shapes = selectShapes(Deno.env.get("COHORT_BENCH_SHAPES"));

  const dataDir = makeDataDir(buildRecords(config.records), PARTITION_BREAK, {
    input: INPUTS,
    output: OUTPUTS,
  });
  const reports: ShapeReport[] = [];
  try {
    for (const def of shapes) {
      // Sequential by design: timed runs and ordered writes must not overlap.
      // deno-lint-ignore no-await-in-loop
      const report = await benchShape(def, config, dataDir);
      reports.push(report);
      const line = JSON.stringify(report);
      console.log(line);
      if (cli.out) {
        // Sequential by design: timed runs and ordered writes must not overlap.
        // deno-lint-ignore no-await-in-loop
        await Deno.writeTextFile(cli.out, line + "\n", {
          append: true,
          create: true,
        });
      }
    }
  } finally {
    await Deno.remove(dataDir, { recursive: true });
  }
  console.error(formatTable(reports));
}

if (import.meta.main) {
  await main();
}
