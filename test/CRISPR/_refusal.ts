import { assertEquals } from "@std/assert";
import type { Creature } from "@creature";
import { CRISPR, type CrisprInterface } from "@reconstruct/CRISPR.ts";
import { getLogger, setLogger, SILENT_LOGGER } from "@utils/Logger.ts";

/**
 * Why `dna` cannot go into `creature`, as the log has it. Checks that what comes
 * back is the creature as it was.
 */
export function refusal(creature: Creature, dna: CrisprInterface): string {
  const warnings: string[] = [];
  const logger = getLogger();
  setLogger({
    ...SILENT_LOGGER,
    warn: (...parts: unknown[]) => warnings.push(parts.join(" ")),
  });
  try {
    const result = new CRISPR(creature).cleaveDNA(dna);
    assertEquals(result.exportJSON(), creature.exportJSON());
  } finally {
    setLogger(logger);
  }
  assertEquals(warnings.length, 1, "one line in the log");
  return warnings[0];
}
