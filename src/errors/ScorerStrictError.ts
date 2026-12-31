/**
 * The `rust_scorer` program was there and failed.
 *
 * Nothing scores in its place, for that once hid a scorer that failed on every
 * creature (Issue #3815). What the program wrote to its standard error is on
 * {@link ScorerStrictError.stderr} as it is, and at the end of the message.
 *
 * @module ScorerStrictError
 */

export type ScorerStrictReason =
  /** It could not start, took too long or ended with an error. */
  | "EXEC_FAILURE"
  /** Its answer could not be read. */
  | "INVALID_OUTPUT"
  /** `outputWeights` came with a cost function that has no use for them. */
  | "OUTPUT_WEIGHTS";

/** Options carrying the scorer diagnostics onto the error. */
export interface ScorerStrictErrorOptions {
  /** Exit code of the scorer process, when one was produced. */
  exitCode?: number;
  /** Raw, untrimmed stderr from the scorer process. */
  stderr?: string;
  /** Underlying error being escalated, preserved for the stack. */
  cause?: unknown;
}

export class ScorerStrictError extends Error {
  override readonly name = "ScorerStrictError";
  readonly reason: ScorerStrictReason;
  /** Exit code of the scorer process (`undefined` when it never ran). */
  readonly exitCode: number | undefined;
  /** The scorer's stderr, verbatim — never trimmed or whitespace-collapsed. */
  readonly stderr: string;

  constructor(
    message: string,
    reason: ScorerStrictReason,
    options: ScorerStrictErrorOptions = {},
  ) {
    const stderr = options.stderr ?? "";
    // The whole point of strict mode is that the operator reads the scorer's
    // own diagnostic, so it goes in the message as well as on the field.
    super(
      stderr.length > 0
        ? `${message}\n--- rust_scorer stderr ---\n${stderr}`
        : message,
      { cause: options.cause },
    );
    this.reason = reason;
    this.exitCode = options.exitCode;
    this.stderr = stderr;
  }
}
