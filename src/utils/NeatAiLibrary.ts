/**
 * NEAT-AI's own Rust library, `libneat_ai`, built from `neat-ai/` in this
 * repository. There is no TypeScript to fall back on: without the library the
 * calls below throw.
 *
 * It is looked for in:
 *
 * 1. `NEAT_AI_LIB_PATH` (the file, or the folder it is in)
 * 2. `~/.cargo/lib/`
 * 3. `target/release/` in the working directory
 * 4. `target/release/` in this repository, for a sibling checkout
 *
 * It is opened on the first call, so a worker that never needs it never does.
 *
 * @module NeatAiLibrary
 */

import { concat } from "@std/bytes/concat";
import { join } from "@std/path/join";
import type { CreatureExport } from "@architecture/CreatureInterfaces.ts";
import {
  ConfigurationError,
  type ConfigurationErrorReason,
} from "@errors/ConfigurationError.ts";
import { DatasetError, type DatasetErrorReason } from "@errors/DatasetError.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import {
  ScorerStrictError,
  type ScorerStrictReason,
} from "@errors/ScorerStrictError.ts";
import { TopologyError } from "@errors/TopologyError.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import { getLogger } from "@utils/Logger.ts";
import { pathFromModuleUrl } from "@utils/ModuleSiblingPath.ts";
import {
  nativeLibraryFileName,
  resolveNativeLibrary,
} from "@utils/NativeLibraryFile.ts";

/** Matches `NEAT_AI_ABI_VERSION` in `neat-ai/src/ffi.rs`. */
const ABI_VERSION = 1;

/** Matches `NEAT_AI_OK`. */
const OK = 0;

/** `NeatAiBuffer` on a 64-bit system: data, len, capacity. */
const BUFFER_BYTES = 24;

const NEWLINE = 10;

/** The calls into the library. */
export const NEAT_AI_SYMBOLS = {
  neat_ai_abi_version: { parameters: [], result: "u32" },
  neat_ai_call: { parameters: ["buffer", "usize", "buffer"], result: "i32" },
  neat_ai_call_async: {
    name: "neat_ai_call",
    parameters: ["buffer", "usize", "buffer"],
    result: "i32",
    nonblocking: true,
  },
  neat_ai_buffer_free: { parameters: ["buffer"], result: "void" },
  neat_ai_weight_exponent: { parameters: ["f64"], result: "i32" },
} as const;

/** What to do when the library is not there. */
export const INSTALL_NEAT_AI =
  "Install it with `./scripts/runlib.sh` in the NEAT-AI repository, " +
  "or set NEAT_AI_LIB_PATH to where it is.";

type NeatAiLibrary = Deno.DynamicLibrary<typeof NEAT_AI_SYMBOLS>;

/** What `neat_ai_call` answers when it fails. */
export interface Failure {
  kind:
    | "invalid"
    | "file"
    | "option"
    | "data"
    | "scorer"
    | "analysis"
    | "training"
    | "threads"
    | "panic"
    | "overdue";
  message: string;
  /** With `option`, `data` and `scorer`: what is wrong. */
  why?: string;
  /** The file or folder a `file` or `data` failure is about. */
  path?: string;
  /** With `scorer`: the exit code of the scorer program, when it had one. */
  exitCode?: number | null;
  /** With `scorer`: what the program wrote to its standard error. */
  stderr?: string;
}

type FileError = (message: string, path: string) => Error;

/**
 * Makes a call on another thread: sends its `lines`, the request and any creatures
 * after it, and gives back those of the answer.
 */
export type Sender = (
  call: string,
  lines: unknown[],
) => Promise<Generator<unknown>>;

let library: NeatAiLibrary | undefined;

/** Without `--allow-env` every variable counts as unset. */
function environmentVariable(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

/** Where to look, in order. */
function neatAiLibrarySearchPaths(): string[] {
  const home = environmentVariable("HOME") ??
    environmentVariable("USERPROFILE");
  const checkout = pathFromModuleUrl("../../target/release");
  return [
    environmentVariable("NEAT_AI_LIB_PATH")?.trim(),
    home && join(home, ".cargo", "lib"),
    join(Deno.cwd(), "target", "release"),
    checkout,
  ].filter((path): path is string => Boolean(path));
}

/** The first library among `searched`, or undefined when there is none. */
export function findNeatAiLibrary(
  searched: string[] = neatAiLibrarySearchPaths(),
): string | undefined {
  const fileName = nativeLibraryFileName("neat_ai");
  for (const candidate of searched) {
    const found = resolveNativeLibrary(candidate, fileName);
    if (found !== null) return found;
  }
  return undefined;
}

/**
 * Opens the library from the first of `searched` that has it.
 *
 * @throws DiscoveryError when none has, or when the one found is of another
 *   version.
 */
export function openNeatAiLibrary(
  searched: string[] = neatAiLibrarySearchPaths(),
): NeatAiLibrary {
  const path = findNeatAiLibrary(searched);
  if (!path) {
    throw new DiscoveryError(
      `NEAT-AI needs its Rust library, ${nativeLibraryFileName("neat_ai")}, ` +
        `and it is in none of: ${searched.join(", ")}. ${INSTALL_NEAT_AI}`,
      "LIBRARY_NOT_FOUND",
    );
  }

  const opened = Deno.dlopen(path, NEAT_AI_SYMBOLS);
  const version = opened.symbols.neat_ai_abi_version();
  if (version !== ABI_VERSION) {
    opened.close();
    throw new DiscoveryError(
      `The NEAT-AI Rust library at ${path} has interface version ${version}, ` +
        `and this version of NEAT-AI needs ${ABI_VERSION}. Install the ` +
        `library that belongs to it.`,
      "LIBRARY_NOT_FOUND",
    );
  }
  getLogger().info(`[NEAT-AI] Rust library loaded from ${path}`);
  return opened;
}

function neatAi(): NeatAiLibrary["symbols"] {
  library ??= openNeatAiLibrary();
  return library.symbols;
}

/** Closes the library if it is open. The next call opens it again. */
export function closeNeatAiLibrary(): void {
  library?.close();
  library = undefined;
}

/**
 * Makes one of the calls in `neat-ai/src/calls.rs` and returns its answer.
 *
 * @param fileError - The error for a file Rust could not use; by default the
 *   file is taken to be a cache.
 * @throws TopologyError when the request makes no sense, ConfigurationError or
 *   ValidationError when an option of evolution is refused, and DiscoveryError
 *   when a file cannot be used (unless `fileError` says otherwise), the library
 *   fails or there is none.
 */
export function callNeatAi<Answer>(
  call: string,
  fields: Record<string, unknown>,
  fileError?: FileError,
): Answer {
  return send(call, [{ call, ...fields }], fileError).next().value as Answer;
}

/**
 * Makes a call about the creature `base`. Gives back its answer and, one at a
 * time, the creatures in it.
 *
 * Each creature crosses in a text of its own, because several large ones are
 * longer than the longest text that V8 allows (Issue #4614).
 *
 * @throws what `callNeatAi` throws.
 */
export function callNeatAiAbout<Answer>(
  call: string,
  base: CreatureExport,
  fields: Record<string, unknown>,
): { answer: Answer; creatures: Iterable<CreatureExport> } {
  return apart(send(call, [{ call, ...fields }, base]));
}

/**
 * Makes a call that gives back creatures it wasn't sent. They come as they do
 * from {@link callNeatAiAbout}.
 *
 * @throws what `callNeatAi` throws.
 */
export function callNeatAiForCreatures<Answer>(
  call: string,
  fields: Record<string, unknown>,
): { answer: Answer; creatures: Iterable<CreatureExport> } {
  return apart(send(call, [{ call, ...fields }]));
}

function apart<Answer>(
  lines: Generator<unknown>,
): { answer: Answer; creatures: Generator<CreatureExport> } {
  const answer = lines.next().value as Answer;
  return { answer, creatures: lines as Generator<CreatureExport> };
}

/** The same as {@link callNeatAi} for a call that takes a while. */
export async function callNeatAiAsync<Answer>(
  call: string,
  fields: Record<string, unknown>,
  sendBy: Sender = sendAsync,
): Promise<Answer> {
  const lines = await sendBy(call, [{ call, ...fields }]);
  return lines.next().value as Answer;
}

/**
 * The same as {@link callNeatAiAsync} for a call about `creatures`, one for each of
 * the `candidates` in `fields` and in the same order.
 */
export async function callNeatAiOnEachAsync<Answer>(
  call: string,
  creatures: CreatureExport[],
  fields: Record<string, unknown>,
  sendBy: Sender = sendAsync,
): Promise<Answer> {
  // The call has no creature of its own, so none of the lines is for it.
  const request = { call, creature: null, ...fields };
  const lines = await sendBy(call, [request, ...creatures]);
  return lines.next().value as Answer;
}

/** The same as {@link callNeatAiAbout} for a call that takes a while. */
export async function callNeatAiAboutAsync<Answer>(
  call: string,
  base: CreatureExport,
  fields: Record<string, unknown>,
  sendBy: Sender = sendAsync,
): Promise<{ answer: Answer; creatures: Generator<CreatureExport> }> {
  return apart(await sendBy(call, [{ call, ...fields }, base]));
}

/** The same as {@link send}, on another thread: this one goes on in the meantime. */
export async function sendAsync(
  call: string,
  lines: unknown[],
): Promise<Generator<unknown>> {
  const native = neatAi();
  const request = encode(lines);
  const buffer = new Uint8Array(BUFFER_BYTES);
  try {
    const status = await native.neat_ai_call_async(
      request,
      BigInt(request.byteLength),
      buffer,
    );
    return readAnswer(call, status, buffer, native);
  } finally {
    // The other thread has only the address, which does not keep it in memory.
    void request.byteLength;
  }
}

/** Sends `lines`, each as JSON, and reads the answer a line at a time. */
export function send(
  call: string,
  lines: unknown[],
  fileError?: FileError,
): Generator<unknown> {
  const native = neatAi();
  const request = encode(lines);
  const buffer = new Uint8Array(BUFFER_BYTES);
  const status = native.neat_ai_call(
    request,
    BigInt(request.byteLength),
    buffer,
  );
  return readAnswer(call, status, buffer, native, fileError);
}

function encode(lines: unknown[]) {
  const encoder = new TextEncoder();
  return concat(
    lines.map((line, at) =>
      encoder.encode((at === 0 ? "" : "\n") + JSON.stringify(line))
    ),
  );
}

function readAnswer(
  call: string,
  status: number,
  buffer: Uint8Array<ArrayBuffer>,
  native: NeatAiLibrary["symbols"],
  fileError?: FileError,
): Generator<unknown> {
  let answer: Generator<unknown>;
  try {
    answer = readLines(copyBytes(buffer));
  } finally {
    native.neat_ai_buffer_free(buffer);
  }
  if (status === OK) return answer;
  throw failed(call, answer.next().value as Failure, fileError);
}

/** The error that says how `call` failed. */
export function failed(
  call: string,
  { kind, message, why, path, exitCode, stderr }: Failure,
  fileError: FileError = (message) =>
    new DiscoveryError(message, "CACHE_UNUSABLE"),
): Error {
  switch (kind) {
    case "invalid":
      return new TopologyError(
        message.includes("there is no call named")
          ? `${message}. The libneat_ai that was found is older than this ` +
            "package. Install the matching one with `./scripts/runlib.sh` in " +
            "the NEAT-AI repository, or point NEAT_AI_LIB_PATH at it"
          : message,
        "INVALID_STATE",
      );
    case "file":
      return fileError(message, path ?? "");
    case "option":
      return why === undefined || why === "OTHER"
        ? new ValidationError(message, "OTHER")
        : new ConfigurationError(message, why as ConfigurationErrorReason);
    case "data":
      return new DatasetError(message, why as DatasetErrorReason, path ?? "");
    case "scorer":
      return new ScorerStrictError(message, why as ScorerStrictReason, {
        exitCode: exitCode ?? undefined,
        stderr,
      });
    default:
      return new DiscoveryError(`${call} failed: ${message}`, "FFI_CRASH");
  }
}

function copyBytes(buffer: Uint8Array): Uint8Array {
  const view = new DataView(buffer.buffer);
  const data = Deno.UnsafePointer.create(view.getBigUint64(0, true));
  if (data === null) return new Uint8Array();
  const bytes = new Uint8Array(Number(view.getBigUint64(8, true)));
  new Deno.UnsafePointerView(data).copyInto(bytes);
  return bytes;
}

/** Each line of `bytes`, read as JSON when it is asked for. */
function* readLines(bytes: Uint8Array): Generator<unknown> {
  const decoder = new TextDecoder();
  let start = 0;
  while (start < bytes.length) {
    const found = bytes.indexOf(NEWLINE, start);
    const end = found < 0 ? bytes.length : found;
    yield JSON.parse(decoder.decode(bytes.subarray(start, end)));
    start = end + 1;
  }
}

/**
 * The power of ten that a weight or bias is filed under: -3 for 0.001, 2 for
 * 500 and -999 for zero.
 */
export function weightExponent(value: number): number {
  if (!Number.isFinite(value)) {
    throw new TopologyError(
      `a weight or bias of ${value} has no power of ten`,
      "INVALID_STATE",
    );
  }
  return neatAi().neat_ai_weight_exponent(value);
}
