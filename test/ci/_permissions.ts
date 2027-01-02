/** A workflow's or a job's `permissions:` block. */
export type Permissions = Record<string, string> | string;

/**
 * True when `permissions` holds any write scope. No block at all means the
 * repository default, which is unknown, so it counts as holding write.
 */
export function holdsWrite(permissions: Permissions | undefined): boolean {
  if (permissions === undefined) return true;
  if (typeof permissions === "string") return permissions === "write-all";
  return Object.values(permissions).includes("write");
}
