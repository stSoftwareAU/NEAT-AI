/**
 * Cohort-mode benchmark for the external `rust_scorer` binary (Issue #4222).
 *
 * Compares the scorer's ordinary directory mode against its `--cohort` mode
 * (NEAT-AI-scorer#683) on synthetic NEAT-AI populations. Each shape writes a
 * directory of `<uuid>.json` creatures, scores it once per mode per repeat, and
 * reports whether both modes agree: the same key set, bit-identical `error` and
 * `score` per creature, and the same ranking by error. Both modes are also
 * checked against a solo reference: every creature is scored alone in
 * single-file mode (`rust_scorer --cost MSE <file> <data>`), and the directory
 * and cohort outputs are compared with those solo results. It does not assert
 * these; a parity mismatch is recorded in the output and never fails the run.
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
 * - `many-near-clone` / `many-diverse` — the near-clone and diverse shapes at
 *   the many-creature cohort size (COHORT_BENCH_MANY_SIZE, 512, width 48). Both
 *   are hosted: the diverse shape is a 512-creature cohort that shares nothing,
 *   and it stays under the scorer's 65,536-node union cap.
 * - `production-near-clone` / `production-diverse` — the near-clone and diverse
 *   shapes at production scale: a sparse topology of about 1,500 neurons and
 *   20,000 synapses (COHORT_BENCH_PRODUCTION_*). Only the diverse shape exceeds
 *   the union cap (65,537 nodes against a limit of 65,536), so cohort mode
 *   reports a fallback to directory mode.
 *
 * Solo reference: after the repeats, each creature is scored alone, one run at
 * a time, and the solo results are compared with the directory and cohort
 * outputs. `soloMs` is the total wall time of those runs. COHORT_BENCH_DIRECTORY_GPU
 * is passed to them, but the scorer's single-creature path runs on the CPU
 * under every mode, so the solo reference is always CPU.
 * COHORT_BENCH_SOLO=off skips the solo pass, and its fields are then null.
 *
 * Setup cost: after the repeats, each mode runs COHORT_BENCH_REPEATS times on a
 * one-record corpus, alternating order. The median approximates the fixed cost
 * per invocation (process start, creature parsing, union build) apart from the
 * per-record forward pass. `directorySetupMedianMs`, `cohortSetupMedianMs` and
 * `cohortSetupStatus` report it.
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
 * mode gets), COHORT_BENCH_MANY_SIZE (512, the cohort size of the `many-*`
 * shapes), COHORT_BENCH_PRODUCTION_HIDDEN (1464), COHORT_BENCH_PRODUCTION_LAYERS
 * (4), COHORT_BENCH_PRODUCTION_FAN_IN (13), and COHORT_BENCH_SOLO (`on` by
 * default, `off` skips the solo reference pass). `NEAT_SCORER_GPU` (default
 * `off`) sets the scorer's backend for both modes. COHORT_BENCH_DIRECTORY_GPU
 * sets it for directory mode and passes it to the solo runs too, but the
 * scorer's single-creature path runs on the CPU under every mode, so the solo
 * reference is always CPU. A GPU host can compare directory mode on the GPU
 * (`auto` or `on`) with cohort mode, which the scorer runs on the CPU only.
 *
 * Timings are indicative only: the host is shared, so expect noise between
 * runs. The parity fields are the reliable output. Large and production shapes
 * write megabyte-scale creatures to a temporary directory, which is removed
 * afterwards.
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

/** Builds one spec from a seeded generator. */
type SpecBuilder = (rand: () => number) => Spec;

/** `near`: incumbent plus variants; `diverse`: unrelated seeds; `mixed`: both. */
type Kind = "near" | "diverse" | "mixed";

/** `dense` and `dense-large` are two-layer; `sparse-production` is deep and fan-in limited. */
type Topology = "dense" | "dense-large" | "sparse-production";

interface ShapeDef {
  name: string;
  kind: Kind;
  topology: Topology;
  recurrent: boolean;
  /** Cohort size comes from `manySize` rather than `size`. */
  many?: boolean;
}

/** One creature's scorer result. `score` is absent from single-file output when the scorer omits it. */
interface ScorerEntry {
  error: number;
  score?: number;
}

type ScorerOutput = Record<string, ScorerEntry>;

interface RunResult {
  ms: number;
  out: ScorerOutput;
  cohortLine: string;
}

/** One scorer process: wall time, parsed stdout object, and stderr. */
interface ScorerProcess {
  ms: number;
  stdout: Record<string, unknown>;
  stderr: string;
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
  manySize: number;
  productionHidden: number;
  productionLayers: number;
  productionFanIn: number;
  repeats: number;
  solo: boolean;
}

interface ShapeReport {
  shape: string;
  creatures: number;
  records: number;
  width: number;
  topology: string;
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
  soloMs: number | null;
  directoryVsSoloBitIdentical: boolean | null;
  directoryVsSoloMaxAbsErrorDiff: number | null;
  cohortVsSoloBitIdentical: boolean | null;
  cohortVsSoloMaxAbsErrorDiff: number | null;
  soloOrderIdenticalToCohort: boolean | null;
  directorySetupMedianMs: number;
  cohortSetupMedianMs: number;
  cohortSetupStatus: string;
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
  { name: "near-clone", kind: "near", topology: "dense", recurrent: false },
  { name: "diverse", kind: "diverse", topology: "dense", recurrent: false },
  { name: "mixed", kind: "mixed", topology: "dense", recurrent: false },
  { name: "recurrent", kind: "near", topology: "dense", recurrent: true },
  {
    name: "large-near-clone",
    kind: "near",
    topology: "dense-large",
    recurrent: false,
  },
  {
    name: "large-diverse",
    kind: "diverse",
    topology: "dense-large",
    recurrent: false,
  },
  {
    name: "many-near-clone",
    kind: "near",
    topology: "dense",
    recurrent: false,
    many: true,
  },
  {
    name: "many-diverse",
    kind: "diverse",
    topology: "dense",
    recurrent: false,
    many: true,
  },
  {
    name: "production-near-clone",
    kind: "near",
    topology: "sparse-production",
    recurrent: false,
  },
  {
    name: "production-diverse",
    kind: "diverse",
    topology: "sparse-production",
    recurrent: false,
  },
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

/** An on/off switch: `on` or `off`, anything else fails loud. */
function envSwitch(name: string, fallback: boolean): boolean {
  const raw = Deno.env.get(name)?.trim();
  if (raw === undefined || raw === "") return fallback;
  if (raw === "on") return true;
  if (raw === "off") return false;
  throw new Error(`${name} must be "on" or "off", was: ${raw}`);
}

/** Fail fast on production topology settings that cannot be built. */
function validateConfig(config: Config): void {
  if (config.productionHidden % config.productionLayers !== 0) {
    throw new Error(
      `COHORT_BENCH_PRODUCTION_HIDDEN (${config.productionHidden}) must be ` +
        `divisible by COHORT_BENCH_PRODUCTION_LAYERS ` +
        `(${config.productionLayers})`,
    );
  }
  if (config.productionFanIn > INPUTS) {
    throw new Error(
      `COHORT_BENCH_PRODUCTION_FAN_IN (${config.productionFanIn}) must not ` +
        `exceed the ${INPUTS} inputs`,
    );
  }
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

/**
 * Sparse production-scale topology: inputs -> `layers` equal hidden layers ->
 * outputs. Each hidden neuron takes `fanIn` sources from the previous level,
 * spaced by a stride so that they are distinct. Every output reads the whole
 * last hidden layer, so no hidden neuron is left without an outward synapse.
 * Hidden squashes alternate LOGISTIC/TANH by hidden counter; outputs are
 * LOGISTIC.
 */
function buildSparseSpec(
  hidden: number,
  layers: number,
  fanIn: number,
  rand: () => number,
): Spec {
  const perLayer = hidden / layers;
  const neurons: CreatureInternal["neurons"] = [];
  const synapses: CreatureInternal["synapses"] = [];
  const layerIndexes: number[][] = [];
  let index = INPUTS;
  let hiddenCount = 0;
  for (let l = 0; l < layers; l++) {
    const layer: number[] = [];
    for (let n = 0; n < perLayer; n++) {
      neurons.push({
        type: "hidden",
        index,
        bias: uniform(rand, -0.1, 0.1),
        squash: hiddenCount % 2 === 0 ? "LOGISTIC" : "TANH",
      });
      layer.push(index++);
      hiddenCount++;
    }
    layerIndexes.push(layer);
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

  let sources = Array.from({ length: INPUTS }, (_, i) => i);
  for (const targets of layerIndexes) {
    const p = sources.length;
    const stride = Math.floor(p / fanIn);
    for (let j = 0; j < targets.length; j++) {
      const picked = Array.from(
        { length: fanIn },
        (_, t) => sources[(j + t * stride) % p],
      );
      if (new Set(picked).size !== fanIn) {
        throw new Error(
          `sparse fan-in ${fanIn} cannot pick distinct sources from ${p} ` +
            `(stride ${stride})`,
        );
      }
      for (const source of picked) {
        synapses.push({
          from: source,
          to: targets[j],
          weight: uniform(rand, -0.5, 0.5),
        });
      }
    }
    sources = targets;
  }
  const lastHidden = layerIndexes[layers - 1];
  for (const output of outputs) {
    for (const source of lastHidden) {
      synapses.push({
        from: source,
        to: output,
        weight: uniform(rand, -0.5, 0.5),
      });
    }
  }
  return { neurons, synapses };
}

/** The width reported for a shape: per-layer size for production. */
function widthOf(def: ShapeDef, config: Config): number {
  if (def.topology === "dense") return config.width;
  if (def.topology === "dense-large") return config.largeWidth;
  return config.productionHidden / config.productionLayers;
}

function specBuilderFor(def: ShapeDef, config: Config): SpecBuilder {
  if (def.topology === "dense") {
    return (rand) => buildSpec(config.width, rand);
  }
  if (def.topology === "dense-large") {
    return (rand) => buildSpec(config.largeWidth, rand);
  }
  return (rand) =>
    buildSparseSpec(
      config.productionHidden,
      config.productionLayers,
      config.productionFanIn,
      rand,
    );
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
  build: SpecBuilder,
  size: number,
): Generator<Creature> {
  const incumbent = build(mulberry32(SEED_INCUMBENT));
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
    const spec = build(mulberry32(SEED_DIVERSE + k));
    yield buildCreature(spec, def.recurrent);
  }
}

/** Write `<uuid>.json` for every creature; only the export and write are timed. */
async function writePopulation(
  dir: string,
  def: ShapeDef,
  build: SpecBuilder,
  size: number,
): Promise<
  {
    writeMs: number;
    count: number;
    neurons: number;
    synapses: number;
    incumbent: string;
    stems: string[];
  }
> {
  const stems = new Set<string>();
  let incumbent = "";
  let writeMs = 0;
  let neurons = 0;
  let synapses = 0;
  for (const creature of population(def, build, size)) {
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
  return {
    writeMs,
    count: stems.size,
    neurons,
    synapses,
    incumbent,
    stems: [...stems],
  };
}

function buildRecords(count: number): DataRecordInterface[] {
  const rand = mulberry32(SEED_DATA);
  return Array.from({ length: count }, () => ({
    input: Float32Array.from({ length: INPUTS }, () => rand()),
    output: Float32Array.from({ length: OUTPUTS }, () => 0.05 + 0.9 * rand()),
  }));
}

/**
 * Run the scorer once with `args` and time it. Non-zero exit, non-JSON stdout
 * or a non-object result throws with the stderr.
 */
async function execScorer(
  binary: string,
  args: string[],
  gpu: string,
): Promise<ScorerProcess> {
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
    throw new Error(
      `rust_scorer stdout is not a JSON object (${label})\n${stderr}`,
    );
  }
  return { ms, stdout: parsed as Record<string, unknown>, stderr };
}

/** Run the scorer over a creatures directory, in directory or cohort mode. */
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
  const run = await execScorer(binary, args, gpu);
  const cohortLine = run.stderr
    .split("\n")
    .filter((line) => line.startsWith("[cohort]"))
    .join(" | ");
  return { ms: run.ms, out: run.stdout as ScorerOutput, cohortLine };
}

/**
 * Score one creature file alone in single-file mode. The output is one JSON
 * object with a numeric `error`; `score` is kept only when it is a number.
 */
async function runSoloScorer(
  binary: string,
  creatureFile: string,
  dataDir: string,
  gpu: string,
): Promise<{ ms: number; entry: ScorerEntry }> {
  const args = ["--cost", "MSE", resolve(creatureFile), resolve(dataDir)];
  const run = await execScorer(binary, args, gpu);
  const error = run.stdout.error;
  if (typeof error !== "number") {
    throw new Error(
      `rust_scorer solo output has no numeric error ` +
        `(${binary} ${args.join(" ")})\n${run.stderr}`,
    );
  }
  const score = run.stdout.score;
  return {
    ms: run.ms,
    entry: { error, score: typeof score === "number" ? score : undefined },
  };
}

/**
 * Score every creature alone, keyed by stem. Sequential by design: solo runs
 * are timed one at a time, so their wall times never overlap.
 */
async function runSoloPass(
  config: Config,
  creaturesDir: string,
  dataDir: string,
  stems: string[],
): Promise<{ ms: number; out: ScorerOutput }> {
  const out: ScorerOutput = {};
  let ms = 0;
  for (const stem of stems) {
    // deno-lint-ignore no-await-in-loop
    const run = await runSoloScorer(
      config.binary,
      join(creaturesDir, `${stem}.json`),
      dataDir,
      config.directoryGpu,
    );
    ms += run.ms;
    out[stem] = run.entry;
  }
  return { ms, out };
}

/**
 * Median wall time of each mode on the one-record corpus, alternating order
 * like the repeats, and the cohort status seen on those runs.
 */
async function measureSetup(
  config: Config,
  creaturesDir: string,
  setupDataDir: string,
): Promise<{
  directoryMedianMs: number;
  cohortMedianMs: number;
  cohortStatus: string;
}> {
  const directoryMs: number[] = [];
  const cohortMs: number[] = [];
  const statuses = new Set<string>();
  for (let r = 0; r < config.repeats; r++) {
    const order = r % 2 === 0 ? [false, true] : [true, false];
    for (const cohort of order) {
      // Sequential by design: timed runs must not overlap.
      // deno-lint-ignore no-await-in-loop
      const run = await runScorer(
        config.binary,
        creaturesDir,
        setupDataDir,
        cohort,
        cohort ? config.cohortGpu : config.directoryGpu,
      );
      if (cohort) {
        cohortMs.push(run.ms);
        statuses.add(cohortStatusOf(run.cohortLine));
      } else {
        directoryMs.push(run.ms);
      }
    }
  }
  return {
    directoryMedianMs: round(median(directoryMs), 3),
    cohortMedianMs: round(median(cohortMs), 3),
    cohortStatus: [...statuses].join("/"),
  };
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

/**
 * Scores match when both are numbers and bit-identical, or when both are
 * absent. A number on one side and nothing on the other is a mismatch.
 */
function sameScore(a: number | undefined, b: number | undefined): boolean {
  if (typeof a === "number" && typeof b === "number") return Object.is(a, b);
  return typeof a !== "number" && typeof b !== "number";
}

/** Symmetric in its two outputs, so either side may be the reference. */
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
    if (!Object.is(d.error, c.error) || !sameScore(d.score, c.score)) {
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
  setupDataDir: string,
): Promise<ShapeReport> {
  const width = widthOf(def, config);
  const size = def.many ? config.manySize : config.size;
  const build = specBuilderFor(def, config);
  const creaturesDir = await Deno.makeTempDir({
    prefix: `rust-scorer-cohort-${def.name}-`,
  });
  try {
    const written = await writePopulation(creaturesDir, def, build, size);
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
    const solo = config.solo
      ? await runSoloPass(config, creaturesDir, dataDir, written.stems)
      : undefined;
    // parity is symmetric, so the solo output goes first in each comparison.
    const soloVsDir = solo ? parity(solo.out, dirOut) : undefined;
    const soloVsCohort = solo ? parity(solo.out, cohortOut) : undefined;
    const setup = await measureSetup(config, creaturesDir, setupDataDir);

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
      topology: def.topology,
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
      soloMs: solo ? round(solo.ms, 3) : null,
      directoryVsSoloBitIdentical: soloVsDir?.bitIdentical ?? null,
      directoryVsSoloMaxAbsErrorDiff: soloVsDir?.maxAbsErrorDiff ?? null,
      cohortVsSoloBitIdentical: soloVsCohort?.bitIdentical ?? null,
      cohortVsSoloMaxAbsErrorDiff: soloVsCohort?.maxAbsErrorDiff ?? null,
      soloOrderIdenticalToCohort: soloVsCohort?.orderIdentical ?? null,
      directorySetupMedianMs: setup.directoryMedianMs,
      cohortSetupMedianMs: setup.cohortMedianMs,
      cohortSetupStatus: setup.cohortStatus,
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
    "solo bit dir/coh",
    "setup dir/coh",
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
    `${r.directoryVsSoloBitIdentical}/${r.cohortVsSoloBitIdentical}`,
    `${r.directorySetupMedianMs}/${r.cohortSetupMedianMs}`,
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
    manySize: envInt("COHORT_BENCH_MANY_SIZE", 512),
    productionHidden: envInt("COHORT_BENCH_PRODUCTION_HIDDEN", 1464),
    productionLayers: envInt("COHORT_BENCH_PRODUCTION_LAYERS", 4),
    productionFanIn: envInt("COHORT_BENCH_PRODUCTION_FAN_IN", 13),
    repeats: envInt("COHORT_BENCH_REPEATS", 3),
    solo: envSwitch("COHORT_BENCH_SOLO", true),
  };
  validateConfig(config);
  const shapes = selectShapes(Deno.env.get("COHORT_BENCH_SHAPES"));

  const dataDir = makeDataDir(buildRecords(config.records), PARTITION_BREAK, {
    input: INPUTS,
    output: OUTPUTS,
  });
  const setupDataDir = makeDataDir(buildRecords(1), PARTITION_BREAK, {
    input: INPUTS,
    output: OUTPUTS,
  });
  const reports: ShapeReport[] = [];
  try {
    for (const def of shapes) {
      // Sequential by design: timed runs and ordered writes must not overlap.
      // deno-lint-ignore no-await-in-loop
      const report = await benchShape(def, config, dataDir, setupDataDir);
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
    await Deno.remove(setupDataDir, { recursive: true });
  }
  console.error(formatTable(reports));
}

if (import.meta.main) {
  await main();
}
