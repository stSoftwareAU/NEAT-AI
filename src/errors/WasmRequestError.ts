/**
 * A request rejected before a Rust rewrite could run. Optional work can retain
 * its original result while reporting this error; it must not treat malformed
 * Rust responses or an unavailable runtime as a request refusal.
 */
import { WasmError } from "@errors/WasmError.ts";

export class WasmRequestError extends WasmError {
  constructor(message: string) {
    super(message, "INVALID_REQUEST");
  }
}
