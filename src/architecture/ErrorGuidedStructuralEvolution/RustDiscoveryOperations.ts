/** Reads what discovery recorded, through the Rust library. */

import { DiscoveryError } from "@errors/DiscoveryError.ts";
import type {
  RustReadInput,
  RustReadResult,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryTypes.ts";
import {
  enterDiscoveryNativeCall,
} from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryTeardownLatch.ts";
import {
  discoveryLibraryLifetime,
  getRustLibSymbols,
  isRustLibraryAvailable,
  readCString,
} from "@architecture/ErrorGuidedStructuralEvolution/RustDiscoveryLibrary.ts";

/**
 * Own a data-call's input, native admission and library through decoding/freeing.
 * Native work may outlive a close request; its pointer must stay valid until the
 * result has been consumed, even when decoding throws.
 */
async function callDiscoveryData<T>(
  inputBuffer: Uint8Array,
  decode: (resultPtr: Deno.PointerObject) => T,
): Promise<T> {
  try {
    return await discoveryLibraryLifetime.run(async () => {
      const release = enterDiscoveryNativeCall();
      if (release === undefined) {
        throw new DiscoveryError(
          "Discovery data call refused: worker teardown has begun",
          "FFI_CRASH",
        );
      }
      try {
        const symbols = getRustLibSymbols();
        const resultPtr = await symbols.read_discovery_records_ffi(
          Deno.UnsafePointer.of(inputBuffer),
        );
        if (resultPtr === null) {
          throw new DiscoveryError(
            "Rust function returned null pointer",
            "FFI_CRASH",
          );
        }
        try {
          return decode(resultPtr);
        } finally {
          symbols.free_discovery_result(resultPtr);
        }
      } finally {
        release();
      }
    });
  } finally {
    // Deno's native thread holds a pointer, not a JS reference to this buffer.
    void inputBuffer.byteLength;
  }
}

/**
 * Reads discovery records from a Parquet file for a specific neuron.
 *
 * @param input - Input containing parquet file path and neuron UUID
 * @returns The read records or null if Rust library is not available
 */
export async function readDiscoveryRecords(
  input: RustReadInput,
): Promise<RustReadResult | null> {
  if (!isRustLibraryAvailable()) {
    return null;
  }

  try {
    // Serialize input to JSON
    const inputJson = JSON.stringify(input);
    const inputBytes = new TextEncoder().encode(inputJson);

    // Allocate memory for input string (C string - null terminated)
    const inputBuffer = new Uint8Array(inputBytes.length + 1);
    inputBuffer.set(inputBytes);
    inputBuffer[inputBytes.length] = 0; // Null terminator

    return await callDiscoveryData(
      inputBuffer,
      (resultPtr) => JSON.parse(readCString(resultPtr)) as RustReadResult,
    );
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
