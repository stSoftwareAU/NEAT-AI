import { join } from "@std/path/join";

/**
 * What this system calls the shared library `name`: `neat_ai` is
 * `libneat_ai.so` on Linux.
 */
export function nativeLibraryFileName(name: string): string {
  switch (Deno.build.os) {
    case "windows":
      return `${name}.dll`;
    case "darwin":
      return `lib${name}.dylib`;
    default:
      return `lib${name}.so`;
  }
}

/**
 * The library at `candidate`, which is the file itself or the folder that
 * holds `fileName`. Null when it is neither.
 */
export function resolveNativeLibrary(
  candidate: string,
  fileName: string,
): string | null {
  try {
    const stat = Deno.statSync(candidate);
    if (stat.isFile) return candidate;
    if (stat.isDirectory) {
      const nestedPath = join(candidate, fileName);
      if (Deno.statSync(nestedPath).isFile) return nestedPath;
    }
  } catch {
    // Not there, or not ours to read: the search goes on.
  }
  return null;
}
