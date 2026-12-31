import { openNeatAiLibrary } from "@utils/NeatAiLibrary.ts";

/** Fails the quality gate when the Rust library is missing or does not load. */
function main(): void {
  try {
    openNeatAiLibrary().close();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`❌ Discovery library unavailable. ${message}`);
    Deno.exit(1);
  }
}

main();
