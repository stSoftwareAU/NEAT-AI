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
 * can refuse at its own wgpu instance creation. So the buffer carries a second
 * cell, the number of native calls the worker has in flight. The parent flips
 * the latch first and then waits (bounded) for that count to reach zero before
 * it terminates the worker: a call dispatched before teardown has then
 * returned, with its wgpu instance long created, rather than being left to
 * initialise a GPU driver while the process winds down. The worker increments
 * the count _before_ it re-checks the latch, so a call is always either
 * refused or visible to the parent's wait — never neither.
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

/** Cell indices: the teardown state, then the native calls in flight. */
const STATE_CELL = 0;
const IN_FLIGHT_CELL = 1;
const LATCH_BYTES = 8;

/** How often {@link DiscoveryTeardownLatch.waitForNativeIdle} re-reads the count. */
const IDLE_POLL_MS = 10;

/** One teardown flag, shareable between a parent and its worker. */
export class DiscoveryTeardownLatch {
  /** The shared memory; post it to the worker so both sides see one cell. */
  readonly buffer: SharedArrayBuffer;
  readonly #cells: Int32Array;

  /**
   * @param buffer - An existing latch buffer to share, or omitted for a new
   *   latch in the running state.
   */
  constructor(buffer: SharedArrayBuffer = new SharedArrayBuffer(LATCH_BYTES)) {
    if (buffer.byteLength < LATCH_BYTES) {
      throw new RangeError(
        `A Discovery teardown latch needs ${LATCH_BYTES} bytes, got ` +
          `${buffer.byteLength}`,
      );
    }
    this.buffer = buffer;
    this.#cells = new Int32Array(buffer, 0, 2);
  }

  /** Marks teardown as begun. Idempotent and never reset. */
  begin(): void {
    Atomics.store(this.#cells, STATE_CELL, TORN_DOWN);
  }

  /** True once {@link begin} has been called on any side of the buffer. */
  hasBegun(): boolean {
    return Atomics.load(this.#cells, STATE_CELL) !== RUNNING;
  }

  /**
   * Registers one native call about to be dispatched. Returns `false` — and
   * registers nothing — when teardown has begun, so the caller must refuse the
   * call. The count goes up before the latch is read: the parent flips the
   * latch and then reads the count, so one of the two always sees the other.
   */
  tryEnterNativeCall(): boolean {
    Atomics.add(this.#cells, IN_FLIGHT_CELL, 1);
    if (this.hasBegun()) {
      this.leaveNativeCall();
      return false;
    }
    return true;
  }

  /** Marks one registered native call as returned. */
  leaveNativeCall(): void {
    Atomics.sub(this.#cells, IN_FLIGHT_CELL, 1);
  }

  /** How many native calls the worker side has registered and not yet left. */
  nativeCallsInFlight(): number {
    return Atomics.load(this.#cells, IN_FLIGHT_CELL);
  }

  /**
   * Resolves `true` once no native call is in flight, or `false` when
   * `timeoutMS` passes first. Polls on a timer rather than blocking the
   * caller's event loop: a pending `Atomics.waitAsync` does not keep a Deno
   * event loop alive, so it could leave this promise unresolved.
   */
  async waitForNativeIdle(timeoutMS: number): Promise<boolean> {
    const deadline = performance.now() + Math.max(0, timeoutMS);
    while (Atomics.load(this.#cells, IN_FLIGHT_CELL) !== 0) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) return false;
      // deno-lint-ignore no-await-in-loop
      await new Promise<void>((resolve) =>
        setTimeout(resolve, Math.min(IDLE_POLL_MS, remaining))
      );
    }
    return true;
  }
}

/** The latch this isolate obeys, or undefined when it adopted none. */
let adoptedLatch: DiscoveryTeardownLatch | undefined;
let nativeLifecycleId: number | undefined;

/** Undefined for unscoped callers; zero means a worker has no safe native ABI. */
export function discoveryNativeLifecycleId(): number | undefined {
  return nativeLifecycleId;
}

/**
 * Makes this isolate obey the given latch buffer. A worker calls it once, at
 * init, with the buffer its parent sent.
 */
export function adoptDiscoveryTeardownLatch(
  buffer: SharedArrayBuffer,
  gpuLifecycleId?: number,
): void {
  adoptedLatch = new DiscoveryTeardownLatch(buffer);
  nativeLifecycleId = gpuLifecycleId;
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

/**
 * Registers a native Discovery call about to be dispatched from this isolate.
 *
 * @returns A release function to call once the native call has returned, or
 *   `undefined` when teardown has begun and the call must be refused. An isolate
 *   that adopted no latch is never refused and gets a no-op release.
 */
export function enterDiscoveryNativeCall(): (() => void) | undefined {
  const latch = adoptedLatch;
  if (latch === undefined) return () => {};
  if (!latch.tryEnterNativeCall()) return undefined;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    latch.leaveNativeCall();
  };
}
