/**
 * Clears away the folders of searches that never ended (Issue #1702).
 *
 * Each search does this itself before it starts, for what is older than a day. The
 * Rust library knows which folders a search still uses, in any process. See
 * `neat-ai/src/discovery/search/folder.rs`.
 */

import { getLogger, type Logger } from "@utils/Logger.ts";
import { callNeatAi } from "@utils/NeatAiLibrary.ts";

const DAY = 24 * 60 * 60 * 1000;

/** Options for orphaned directory cleanup. */
export interface CleanupOptions {
  /**
   * How long nothing was added to a directory before it is removed, in
   * milliseconds. Defaults to 24 hours.
   */
  maxAgeMs?: number;
}

/**
 * Removes the directories in `baseDir` that no search uses any more and that are
 * old enough.
 *
 * @param baseDir - The discovery base directory (e.g., `.discovery`).
 * @returns The names of the directories that were removed.
 */
export function cleanOrphanedDiscoveryDirs(
  baseDir: string,
  { maxAgeMs = DAY }: CleanupOptions = {},
): string[] {
  return clear({ folder: baseDir, olderThan: maxAgeMs });
}

/**
 * Removes ALL directories in `baseDir`, also new ones and those that a search
 * uses. For when the disk is full.
 *
 * @param baseDir - The discovery base directory (e.g., `.discovery`).
 * @returns The names of the directories that were removed.
 * @throws Error if baseDir is empty.
 */
export function forceCleanAllDiscoveryDirs(baseDir: string): string[] {
  if (!baseDir?.trim()) {
    throw new Error(
      "Base directory path must not be empty for force cleanup.",
    );
  }
  return clear({ folder: baseDir, all: true });
}

function clear(what: Record<string, unknown>): string[] {
  const { removed, lines } = callNeatAi<{
    removed: string[];
    lines: { level: keyof Logger; text: string }[];
  }>("discovery.clearFolders", what);
  for (const { level, text } of lines) getLogger()[level](text);
  return removed;
}
