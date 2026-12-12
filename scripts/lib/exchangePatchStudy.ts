/**
 * UUID-keyed exchange patch against a whole creature export — Issue #3910.
 *
 * An island exchange moves a creature between machines as its export JSON. The
 * question this module answers is how much smaller a patch keyed by neuron
 * `uuid` and synapse identity `(fromUUID, toUUID, type ?? null)` is than the
 * whole target file, and how that compares with what a git fetch actually
 * delivers to a receiver that already holds the base.
 *
 * Neurons and synapses are diffed as ordered sequences because array order is
 * load-bearing and must be reproduced exactly. A patch therefore records where
 * each element goes, not only which elements exist. An element is kept in place
 * when it sits in the longest increasing run of surviving base positions and its
 * value is unchanged; every other target element is placed after the element
 * that precedes it in the target.
 *
 * A measurement harness, not a production code path: nothing under `src/`
 * imports it, and the patch shape here is what the study measures rather than a
 * wire format the library reads.
 *
 * @module exchangePatchStudy
 */

// cspell:ignore PACKFILE

import { join } from "@std/path";

const encoder = new TextEncoder();
const strictDecoder = new TextDecoder("utf-8", { fatal: true });

type Side = "base" | "target";

/** Ordered changes to one array: what leaves, and what is placed where. */
export interface OrderedPatch {
  /**
   * Identity keys present in base and absent from target. Neurons use the uuid
   * string; synapses use the `[from, to, type|null]` tuple.
   */
  removed: unknown[];
  /**
   * Target elements that are new, moved, or changed, in target order. `after`
   * is the identity key of the element immediately before this one in the
   * target (`null` for the first element); `value` is the full target element.
   */
  placed: { after: unknown; value: Record<string, unknown> }[];
}

/** A patch turning one creature export into another. */
export interface ExchangePatch {
  version: 1;
  baseSha256: string;
  targetSha256: string;
  /** Top-level fields (other than neurons/synapses) that are new or changed. */
  top: Record<string, unknown>;
  /** Top-level fields (other than neurons/synapses) present only in base. */
  topRemoved: string[];
  neurons: OrderedPatch;
  synapses: OrderedPatch;
}

/** One base-to-target pair, measured in bytes and in changed elements. */
export interface PairReport {
  base: string;
  target: string;
  fullBytes: number;
  fullGzipBytes: number;
  patchBytes: number;
  patchGzipBytes: number;
  /**
   * Bytes a receiver that already holds the base receives when it fetches the
   * target over git: the size of the thin pack observed on a real fetch.
   */
  gitFetchBytes: number | null;
  neuronsRemoved: number;
  neuronsPlaced: number;
  synapsesRemoved: number;
  synapsesPlaced: number;
  /** Top-level fields changed, added or removed. */
  topChanged: number;
  reconstructsExactly: boolean;
}

export interface StudySummary {
  pairCount: number;
  reconstructedAll: boolean;
  medianFullBytes: number;
  medianFullGzipBytes: number;
  medianPatchBytes: number;
  medianPatchGzipBytes: number;
  medianGitFetchBytes: number | null;
  minRatioGzip: number;
  medianRatioGzip: number;
  maxRatioGzip: number;
}

export interface StudyResult {
  pairs: PairReport[];
  summary: StudySummary;
}

/** How one array's elements are identified, and how their keys are written. */
interface Identity {
  readonly field: "neurons" | "synapses";
  /** The wire-form identity key of one element. Validates the element. */
  keyOf(element: unknown, where: string): unknown;
  /** The in-memory id of a wire-form key. Validates the key. */
  idOfKey(key: unknown): string;
}

interface Entry {
  id: string;
  key: unknown;
  element: Record<string, unknown>;
}

interface ParsedSide {
  doc: Record<string, unknown>;
  neurons: Entry[];
  synapses: Entry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const NEURONS: Identity = {
  field: "neurons",
  keyOf(element, where) {
    if (!isRecord(element)) throw new Error(`${where} is not an object`);
    if (typeof element.uuid !== "string") {
      throw new Error(`${where} has no string uuid`);
    }
    return element.uuid;
  },
  idOfKey(key) {
    if (typeof key !== "string") {
      throw new Error(
        `neurons key ${JSON.stringify(key)} is not a uuid string`,
      );
    }
    return key;
  },
};

const SYNAPSES: Identity = {
  field: "synapses",
  keyOf(element, where) {
    if (!isRecord(element)) throw new Error(`${where} is not an object`);
    if (typeof element.fromUUID !== "string") {
      throw new Error(`${where} has no string fromUUID`);
    }
    if (typeof element.toUUID !== "string") {
      throw new Error(`${where} has no string toUUID`);
    }
    const type = element.type ?? null;
    if (typeof type !== "string" && type !== null) {
      throw new Error(`${where} has a type that is not a string`);
    }
    return [element.fromUUID, element.toUUID, type];
  },
  idOfKey(key) {
    if (
      !Array.isArray(key) || key.length !== 3 || typeof key[0] !== "string" ||
      typeof key[1] !== "string" ||
      (key[2] !== null && typeof key[2] !== "string")
    ) {
      throw new Error(
        `synapses key ${JSON.stringify(key)} is not [from, to, type|null]`,
      );
    }
    return JSON.stringify(key);
  },
};

/**
 * Canonical JSON: object keys sorted recursively, array order kept. Used for
 * value equality, so key order in the source file does not count as a change.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => sortKeys(item));
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeys(value[key]);
    }
    return sorted;
  }
  return value;
}

/** Lower-case hexadecimal SHA-256 of the given bytes. */
export async function sha256Hex(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Parses one export and indexes its neurons and synapses by identity.
 *
 * @throws {Error} When the text is not JSON, lacks a `neurons` or `synapses`
 * array, has an element without its identity fields, or repeats an identity.
 */
function parseExport(text: string, side: Side): ParsedSide {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${side} is not valid JSON: ${reason}`);
  }
  if (!isRecord(parsed)) throw new Error(`${side} is not a JSON object`);
  return {
    doc: parsed,
    neurons: indexed(parsed, NEURONS, side),
    synapses: indexed(parsed, SYNAPSES, side),
  };
}

function indexed(
  doc: Record<string, unknown>,
  identity: Identity,
  side: Side,
): Entry[] {
  const list = doc[identity.field];
  if (!Array.isArray(list)) {
    throw new Error(`${side} has no \`${identity.field}\` array`);
  }
  const seen = new Set<string>();
  return list.map((element: unknown, i: number): Entry => {
    const key = identity.keyOf(element, `${side} ${identity.field}[${i}]`);
    const id = identity.idOfKey(key);
    if (seen.has(id)) {
      throw new Error(
        `${side} has a duplicate ${identity.field} identity ${
          JSON.stringify(key)
        }`,
      );
    }
    seen.add(id);
    return { id, key, element: element as Record<string, unknown> };
  });
}

/**
 * Indices into `values` that form one longest strictly increasing subsequence
 * (patience sorting, O(n log n)). The values are distinct.
 */
function longestIncreasing(values: number[]): boolean[] {
  const tails: number[] = [];
  const previous = new Array<number>(values.length).fill(-1);
  for (let i = 0; i < values.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]] < values[i]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) previous[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const member = new Array<boolean>(values.length).fill(false);
  let cursor = tails.length > 0 ? tails[tails.length - 1] : -1;
  while (cursor !== -1) {
    member[cursor] = true;
    cursor = previous[cursor];
  }
  return member;
}

/** Ordered diff of one array: removals, and every target element to place. */
function diffOrdered(base: Entry[], target: Entry[]): OrderedPatch {
  const baseIndex = new Map<string, number>();
  base.forEach((entry, i) => baseIndex.set(entry.id, i));
  const targetIds = new Set(target.map((entry) => entry.id));

  const removed = base
    .filter((entry) => !targetIds.has(entry.id))
    .map((entry) => entry.key);

  // Target positions of elements that also exist in base, and their base
  // positions in target order. The longest increasing run of the latter is the
  // set that can stay where it is.
  const sharedTarget: number[] = [];
  const sharedBase: number[] = [];
  target.forEach((entry, t) => {
    const b = baseIndex.get(entry.id);
    if (b !== undefined) {
      sharedTarget.push(t);
      sharedBase.push(b);
    }
  });
  const inRun = longestIncreasing(sharedBase);

  const keptInPlace = new Set<number>();
  sharedTarget.forEach((t, k) => {
    if (!inRun[k]) return;
    const before = base[sharedBase[k]].element;
    if (canonicalJson(before) === canonicalJson(target[t].element)) {
      keptInPlace.add(t);
    }
  });

  const placed: OrderedPatch["placed"] = [];
  target.forEach((entry, t) => {
    if (keptInPlace.has(t)) return;
    placed.push({
      after: t === 0 ? null : target[t - 1].key,
      value: entry.element,
    });
  });
  return { removed, placed };
}

/**
 * Rebuilds one array from base, the removals and the placements.
 *
 * Base order minus the removed and re-placed identities is linked in a Map
 * (key to next id, `null` as the head sentinel), so each placement is a
 * constant-time splice and the whole apply is linear in the array length.
 *
 * @throws {Error} When the patch removes an identity base lacks, places one
 * twice, or places after an identity that is not present at that point.
 */
function applyOrdered(
  base: Entry[],
  patch: OrderedPatch,
  identity: Identity,
): Record<string, unknown>[] {
  const field = identity.field;
  const baseIds = new Set(base.map((entry) => entry.id));
  const dropped = new Set<string>();

  for (const key of patch.removed) {
    const id = identity.idOfKey(key);
    if (!baseIds.has(id)) {
      throw new Error(
        `patch removes ${field} ${
          JSON.stringify(key)
        }, which the base does not contain`,
      );
    }
    dropped.add(id);
  }

  const placed = patch.placed.map((p, i) => {
    const id = identity.idOfKey(
      identity.keyOf(p.value, `patch ${field}.placed[${i}]`),
    );
    return { id, after: p.after, value: p.value };
  });
  const placedIds = new Set<string>();
  for (const p of placed) {
    if (placedIds.has(p.id)) {
      throw new Error(`patch places ${field} ${p.id} twice`);
    }
    placedIds.add(p.id);
    if (baseIds.has(p.id)) dropped.add(p.id);
  }

  const values = new Map<string, Record<string, unknown>>();
  const next = new Map<string | null, string | null>();
  let previous: string | null = null;
  for (const entry of base) {
    if (dropped.has(entry.id)) continue;
    values.set(entry.id, entry.element);
    next.set(previous, entry.id);
    previous = entry.id;
  }
  next.set(previous, null);

  for (const p of placed) {
    const anchor = p.after === null ? null : identity.idOfKey(p.after);
    const following = next.get(anchor);
    if (following === undefined) {
      throw new Error(
        `patch places ${field} ${p.id} after ${
          JSON.stringify(p.after)
        }, which is not present at that point`,
      );
    }
    next.set(anchor, p.id);
    next.set(p.id, following);
    values.set(p.id, p.value);
  }

  const out: Record<string, unknown>[] = [];
  let cursor = next.get(null) ?? null;
  while (cursor !== null) {
    const element = values.get(cursor);
    if (element === undefined) {
      throw new Error(`internal: ${field} ${cursor} has no value`);
    }
    out.push(element);
    cursor = next.get(cursor) ?? null;
  }
  return out;
}

/**
 * Diffs two export texts into a patch.
 *
 * @throws {Error} Naming the side (`base` or `target`) and the field when either
 * export lacks a `neurons` or `synapses` array, has an element without its
 * identity, or repeats an identity.
 */
export async function diffExchange(
  baseText: string,
  targetText: string,
): Promise<ExchangePatch> {
  const base = parseExport(baseText, "base");
  const target = parseExport(targetText, "target");

  const top: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(target.doc)) {
    if (key === "neurons" || key === "synapses") continue;
    if (
      !Object.hasOwn(base.doc, key) ||
      canonicalJson(base.doc[key]) !== canonicalJson(value)
    ) {
      top[key] = value;
    }
  }
  const topRemoved = Object.keys(base.doc).filter((key) =>
    key !== "neurons" && key !== "synapses" && !Object.hasOwn(target.doc, key)
  );

  return {
    version: 1,
    baseSha256: await sha256Hex(encoder.encode(baseText)),
    targetSha256: await sha256Hex(encoder.encode(targetText)),
    top,
    topRemoved,
    neurons: diffOrdered(base.neurons, target.neurons),
    synapses: diffOrdered(base.synapses, target.synapses),
  };
}

/**
 * Applies a patch to the base text it was made against.
 *
 * @throws {Error} With "base checksum mismatch" and both hashes when the base
 * is not the one the patch was made against; on an unknown `version`; and when
 * the patch cannot be applied to the base.
 */
export async function applyExchange(
  baseText: string,
  patch: ExchangePatch,
): Promise<Record<string, unknown>> {
  if (patch.version !== 1) {
    throw new Error(`unsupported exchange patch version ${patch.version}`);
  }
  const digest = await sha256Hex(encoder.encode(baseText));
  if (digest !== patch.baseSha256) {
    throw new Error(
      `base checksum mismatch: the patch was made against ${patch.baseSha256}, ` +
        `but the base hashes to ${digest}`,
    );
  }

  for (const field of ["neurons", "synapses"]) {
    if (Object.hasOwn(patch.top, field)) {
      throw new Error(
        `patch top-level field ${field} must be an ordered patch`,
      );
    }
  }

  const base = parseExport(baseText, "base");
  const neurons = applyOrdered(base.neurons, patch.neurons, NEURONS);
  const synapses = applyOrdered(base.synapses, patch.synapses, SYNAPSES);

  const removedTop = new Set(patch.topRemoved);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base.doc)) {
    if (key === "neurons") {
      out[key] = neurons;
    } else if (key === "synapses") {
      out[key] = synapses;
    } else if (removedTop.has(key)) {
      continue;
    } else {
      out[key] = Object.hasOwn(patch.top, key) ? patch.top[key] : value;
    }
  }
  for (const [key, value] of Object.entries(patch.top)) {
    if (!Object.hasOwn(out, key)) out[key] = value;
  }
  return out;
}

async function gzipBytes(bytes: Uint8Array<ArrayBuffer>): Promise<number> {
  const compressed = new Blob([bytes]).stream().pipeThrough(
    new CompressionStream("gzip"),
  );
  return (await new Response(compressed).arrayBuffer()).byteLength;
}

async function runGit(
  git: string,
  args: string[],
  options: { stdin?: Uint8Array; cwd?: string; env?: Record<string, string> } =
    {},
): Promise<Uint8Array> {
  const stdin = options.stdin ?? null;
  const child = new Deno.Command(git, {
    args,
    cwd: options.cwd,
    env: options.env,
    stdin: stdin === null ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  if (stdin !== null) {
    const writer = child.stdin.getWriter();
    await writer.write(stdin);
    await writer.close();
  }
  const output = await child.output();
  if (!output.success) {
    throw new Error(
      `${git} ${args.join(" ")} failed: ${
        new TextDecoder().decode(output.stderr)
      }`,
    );
  }
  return output.stdout;
}

/**
 * Bytes a receiver that already holds `baseBytes` receives when it fetches
 * `targetBytes` over git. Observed, not estimated: a sender repository holds the
 * base commit and then the target commit, a receiver clones the base, and the
 * pack the receiver's `git fetch` is sent is captured with `GIT_TRACE_PACKFILE`.
 * The remote is a local `file://` bare repository, so git's own pack-objects
 * negotiates the thin pack against the base the receiver reports holding. The
 * count includes the new commit and tree, which are a few hundred bytes.
 *
 * @throws {Error} With git's stderr when any git invocation fails, or when the
 * fetch sent no pack.
 */
export async function gitFetchBytes(
  baseBytes: Uint8Array,
  targetBytes: Uint8Array,
  git = "git",
): Promise<number> {
  const root = await Deno.makeTempDir({ prefix: "exchange-patch-git-" });
  try {
    const origin = join(root, "origin.git");
    const work = join(root, "work");
    const receiver = join(root, "receiver");
    const tracePath = join(root, "fetch.pack");
    const identity = [
      "-c",
      "user.name=study",
      "-c",
      "user.email=s@example.invalid",
    ];
    const config = ["-c", "gc.auto=0"];

    await runGit(git, ["init", "-q", "--bare", origin]);
    await runGit(git, ["init", "-q", "-b", "main", work]);

    const publish = async (bytes: Uint8Array, message: string) => {
      await Deno.writeFile(join(work, "champion.json"), bytes);
      await runGit(git, [...config, "add", "champion.json"], { cwd: work });
      await runGit(
        git,
        [
          ...config,
          ...identity,
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          message,
        ],
        { cwd: work },
      );
      await runGit(git, [...config, "push", "-q", origin, "main"], {
        cwd: work,
      });
    };

    await publish(baseBytes, "base");
    await runGit(git, [...config, "clone", "-q", `file://${origin}`, receiver]);
    await publish(targetBytes, "target");

    await runGit(git, [...config, "fetch", "-q", "origin"], {
      cwd: receiver,
      env: { GIT_TRACE_PACKFILE: tracePath },
    });
    const received = (await Deno.stat(tracePath)).size;
    if (received === 0) throw new Error("git fetch sent no pack");
    return received;
  } finally {
    await Deno.remove(root, { recursive: true });
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

async function pairReport(
  base: { name: string; bytes: Uint8Array<ArrayBuffer> },
  target: { name: string; bytes: Uint8Array<ArrayBuffer> },
  gitDelta: boolean,
): Promise<PairReport> {
  const baseText = strictDecoder.decode(base.bytes);
  const targetText = strictDecoder.decode(target.bytes);
  const patch = await diffExchange(baseText, targetText);
  const patchBytes = encoder.encode(JSON.stringify(patch));
  const rebuilt = await applyExchange(baseText, patch);
  return {
    base: base.name,
    target: target.name,
    fullBytes: target.bytes.byteLength,
    fullGzipBytes: await gzipBytes(target.bytes),
    patchBytes: patchBytes.byteLength,
    patchGzipBytes: await gzipBytes(patchBytes),
    gitFetchBytes: gitDelta
      ? await gitFetchBytes(base.bytes, target.bytes)
      : null,
    neuronsRemoved: patch.neurons.removed.length,
    neuronsPlaced: patch.neurons.placed.length,
    synapsesRemoved: patch.synapses.removed.length,
    synapsesPlaced: patch.synapses.placed.length,
    topChanged: Object.keys(patch.top).length + patch.topRemoved.length,
    reconstructsExactly: canonicalJson(rebuilt) ===
      canonicalJson(JSON.parse(targetText)),
  };
}

function summarise(pairs: PairReport[], gitDelta: boolean): StudySummary {
  const ratios = pairs.map((p) => p.fullGzipBytes / p.patchGzipBytes);
  const fetches = pairs.map((p) => p.gitFetchBytes ?? 0);
  return {
    pairCount: pairs.length,
    reconstructedAll: pairs.every((p) => p.reconstructsExactly),
    medianFullBytes: median(pairs.map((p) => p.fullBytes)),
    medianFullGzipBytes: median(pairs.map((p) => p.fullGzipBytes)),
    medianPatchBytes: median(pairs.map((p) => p.patchBytes)),
    medianPatchGzipBytes: median(pairs.map((p) => p.patchGzipBytes)),
    medianGitFetchBytes: gitDelta ? median(fetches) : null,
    minRatioGzip: ratios.reduce((a, b) => Math.min(a, b)),
    medianRatioGzip: median(ratios),
    maxRatioGzip: ratios.reduce((a, b) => Math.max(a, b)),
  };
}

/**
 * Largest export `studyDirectory` reads, in bytes. A real creature export is
 * about 10 MB, so 64 MiB leaves generous headroom while keeping a stray or
 * hostile file from being allocated whole and then decoded, parsed and copied.
 */
export const DEFAULT_MAX_EXPORT_BYTES = 64 * 1024 * 1024;

/**
 * Reads `path` in full, but never holds more than `limit` bytes and never reads
 * past `limit + 1`: the size is checked on the bytes actually read, so a file
 * that grows after a stat, or a special file that reports no size, is still
 * refused.
 *
 * @throws {Error} Naming the file and the limit when the file is larger.
 */
async function readBounded(
  path: string,
  name: string,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = () =>
    new Error(`export ${name} is larger than the ${limit}-byte limit`);
  using file = await Deno.open(path, { read: true });
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  while (total <= limit) {
    const chunk = new Uint8Array(Math.min(1 << 20, limit + 1 - total));
    // deno-lint-ignore no-await-in-loop -- each read depends on how much has been read so far
    const n = await file.read(chunk);
    if (n === null) break;
    total += n;
    if (total > limit) throw tooLarge();
    chunks.push(chunk.subarray(0, n));
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Studies every consecutive pair of `*.json` exports in `dir`, in file-name
 * ascending order (publication order, oldest first). Each export is read under
 * `maxExportBytes` (default {@link DEFAULT_MAX_EXPORT_BYTES}); only regular
 * files directly inside `dir` are read.
 *
 * @throws {Error} When fewer than two `.json` files are present, an export is
 * larger than `maxExportBytes`, a file is not valid UTF-8, or either side of a
 * pair fails to diff.
 */
export async function studyDirectory(
  dir: string,
  options: { gitDelta: boolean; maxExportBytes?: number },
): Promise<StudyResult> {
  const limit = options.maxExportBytes ?? DEFAULT_MAX_EXPORT_BYTES;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error(`maxExportBytes must be a positive integer, got ${limit}`);
  }
  const names: string[] = [];
  for await (const entry of Deno.readDir(dir)) {
    if (entry.isFile && entry.name.endsWith(".json")) names.push(entry.name);
  }
  names.sort();
  if (names.length < 2) {
    throw new Error(
      `need at least 2 .json exports to form a pair, found ${names.length}`,
    );
  }

  const pairs: PairReport[] = [];
  let previous = {
    name: names[0],
    bytes: await readBounded(join(dir, names[0]), names[0], limit),
  };
  for (let i = 1; i < names.length; i++) {
    // deno-lint-ignore no-await-in-loop -- sequential on purpose: at most two exports are held in memory at once
    const bytes = await readBounded(join(dir, names[i]), names[i], limit);
    const current = { name: names[i], bytes };
    // deno-lint-ignore no-await-in-loop -- sequential on purpose, so each pair's report is ordered and its files are released
    pairs.push(await pairReport(previous, current, options.gitDelta));
    previous = current;
  }
  return { pairs, summary: summarise(pairs, options.gitDelta) };
}
