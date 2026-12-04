/**
 * Finds the GPU driver libraries a process has mapped (Issue #4200).
 *
 * A wgpu instance on Linux loads the Vulkan loader, Mesa and libLLVM into the
 * process. Those mappings are the observable effect the GPU-off and teardown
 * tests check for, so the matcher lives once here rather than being retyped in
 * each child or worker script.
 */

/** The library families the issue names: Vulkan, EGL, GL/GLX and LLVM. */
const GPU_LIBRARY = /lib(vulkan|EGL|GL|GLX|LLVM)[^/]*$/;

/**
 * Returns the sorted, de-duplicated file names of the GPU driver libraries
 * listed in the text of a Linux `/proc/<pid>/maps` file.
 */
export function mappedGpuLibraries(mapsText: string): string[] {
  const found = new Set<string>();
  for (const line of mapsText.split("\n")) {
    const slash = line.indexOf("/");
    if (slash < 0) continue;
    const mapped = line.slice(slash);
    if (!GPU_LIBRARY.test(mapped)) continue;
    found.add(mapped.slice(mapped.lastIndexOf("/") + 1));
  }
  return [...found].sort();
}

/** The GPU driver libraries mapped into this process, or `[]` off Linux. */
export function currentGpuLibraries(): string[] {
  if (Deno.build.os !== "linux") return [];
  return mappedGpuLibraries(Deno.readTextFileSync("/proc/self/maps"));
}
