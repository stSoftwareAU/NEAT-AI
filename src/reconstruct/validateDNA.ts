import { CrisprError, type CrisprErrorCode } from "@errors/CrisprError.ts";
import type { CrisprInterface, RefusedDNA } from "@reconstruct/CRISPR.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";
import { plain } from "@utils/PlainJson.ts";

/**
 * Validates a CRISPR DNA object at runtime, ensuring all required fields
 * are present and have correct types before processing.
 *
 * Accepts both current field names (neurons/synapses) and legacy field
 * names (nodes/connections) since the Upgrade step normalises these.
 *
 * @param dna - The unknown input to validate as CrisprInterface.
 * @returns The validated CrisprInterface object.
 * @throws {CrisprError} Descriptive error if the DNA is malformed.
 */
export function validateDNA(dna: unknown): CrisprInterface {
  const { refused } = callNeatAi<{ refused?: RefusedDNA }>("crispr.check", {
    dna: plain(dna),
  });
  if (refused) {
    throw new CrisprError(refused.message, refused.code as CrisprErrorCode);
  }
  return dna as CrisprInterface;
}
