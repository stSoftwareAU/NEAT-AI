/**
 * Discovery teardown latch (Issue #4200).
 *
 * On GRQ-7 a worker thread that could not be stopped at teardown was still
 * inside NEAT-AI-Discovery when the process began to exit, and a GPU driver
 * (Mesa / libLLVM) was initialised in that window. Once teardown has begun, no
 * worker may start a GPU probe, a native analysis pass, or a fresh load of the
 * Discovery library.
 *
 * The latch is one `Int32` cell in a `SharedArrayBuffer`. The parent's
 * `WorkerHandler` owns it and hands the buffer to its worker at init, so the
 * parent can flip it with no message round-trip: the worker reads it
 * synchronously with `Atomics.load` before every GPU-reaching FFI call, even
 * while its event loop is busy. The parent sets it as soon as teardown starts
 * (before the persist) and again in `terminate()`.
 *
 * The latch is JavaScript-side: it stops new calls into the library, but it
 * cannot reach a native call already dispatched, which only NEAT-AI-Discovery
 * can refuse at its own wgpu instance creation.
 *
 * Each worker has its own latch, so one worker being torn down never refuses
 * GPU work to the next run in the same process. An isolate that has adopted no
 * latch (the main thread, or a direct/mock worker) is never refused by it.
 *
 * @module
 */

/** Cell values. */
const RUNNING = 0;
const TORN_DOWN = 1;

/** One teardown flag, shareable between a parent and its worker. */
export class DiscoveryTeardownLatch {
  /** The shared memory; post it to the worker so both sides see one cell. */
  readonly buffer: SharedArrayBuffer;
  readonly #cells: Int32Array;

  /**
   * @param buffer - An existing latch buffer to share, or omitted for a new
   *   latch in the running state.
   */
  constructor(buffer: SharedArrayBuffer = new SharedArrayBuffer(4)) {
    this.buffer = buffer;
    this.#cells = new Int32Array(buffer, 0, 1);
  }

  /** Marks teardown as begun. Idempotent and never reset. */
  begin(): void {
    Atomics.store(this.#cells, 0, TORN_DOWN);
  }

  /** True once {@link begin} has been called on any side of the buffer. */
  hasBegun(): boolean {
    return Atomics.load(this.#cells, 0) !== RUNNING;
  }
}

/** The latch this isolate obeys, or undefined when it adopted none. */
let adoptedLatch: DiscoveryTeardownLatch | undefined;

/**
 * Makes this isolate obey the given latch buffer. A worker calls it once, at
 * init, with the buffer its parent sent.
 */
export function adoptDiscoveryTeardownLatch(buffer: SharedArrayBuffer): void {
  adoptedLatch = new DiscoveryTeardownLatch(buffer);
}

/**
 * Returns why Discovery must not start new native GPU work in this isolate
 * because teardown has begun, or `undefined` when it may.
 */
export function discoveryTeardownReason(): string | undefined {
  if (adoptedLatch?.hasBegun() !== true) return undefined;
  return "worker teardown has begun, so no new GPU probe, native analysis " +
    "or Discovery library load may start";
}
