// Validation needs this state without loading creature serialisation or scoring.

/** Default directory diagnostic dumps are written to. */
export const DIAGNOSTICS_DIR = ".diagnostics";

let diagnosticsDir: string = DIAGNOSTICS_DIR;

/** The directory diagnostic dumps are currently written to. */
export function getDiagnosticsDir(): string {
  return diagnosticsDir;
}

/**
 * Redirect diagnostic dumps to `dir`.
 * Call with no argument to restore the default directory.
 * @param dir - Target directory; must be a non-empty string.
 */
export function setDiagnosticsDir(dir: string = DIAGNOSTICS_DIR): void {
  if (dir.trim().length === 0) {
    throw new Error("diagnostics directory must be a non-empty string");
  }
  diagnosticsDir = dir;
}
