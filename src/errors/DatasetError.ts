/**
 * Typed error for vanished / unreadable training datasets.
 *
 * Issue #3412: When the training dataset directory or a `.bin` file is deleted
 * out from under a running discovery (files vanish mid-read), the raw
 * `Deno.errors.NotFound` was previously swallowed downstream and re-surfaced as
 * a misleading `AssertionError: Error is not finite: Infinity`. A `DatasetError`
 * fails loud and clear (Issue #3234 — never fail silently), naming the missing
 * file/directory so the operator debugs the real fault rather than a
 * numeric-stability assertion.
 *
 * Consumers can catch `DatasetError` and inspect `reason` / `path` to handle
 * specific failure modes programmatically.
 *
 * @module DatasetError
 */

export type DatasetErrorReason =
  /** The dataset directory itself is gone (e.g. `rm -rf` mid-run). */
  | "DIRECTORY_MISSING"
  /** A `.bin` file disappeared between listing and reading it. */
  | "FILE_MISSING"
  /**
   * The dataset directory is there but cannot be read, e.g. permission denied;
   * or a `.bin` file in it cannot be sized for a reason other than vanishing.
   */
  | "UNREADABLE"
  /** The directory exists but holds no `.bin` training files. */
  | "NO_DATA_FILES"
  /**
   * The dataset is present but malformed — e.g. a `.bin` whose length is not a
   * whole multiple of the record size. Issue #3541: this is a *data* fault, so
   * it is never retryable on another scoring backend; the WASM path reads the
   * same bytes and fails the same way with a worse message.
   */
  | "CORRUPT_DATA"
  /**
   * The corpus carries a provenance record (`manifest.json`) that cannot be
   * read as one, or whose record counts contradict the sample rate it states.
   * Issue #3926: reading a corrupt manifest as "no manifest" would report full
   * fidelity for a run that scored a fraction of the corpus.
   */
  | "CORRUPT_PROVENANCE";

export class DatasetError extends Error {
  override readonly name = "DatasetError";
  readonly reason: DatasetErrorReason;
  /** The dataset file or directory path that could not be read. */
  readonly path: string;

  constructor(message: string, reason: DatasetErrorReason, path: string) {
    super(message);
    this.reason = reason;
    this.path = path;
  }
}
