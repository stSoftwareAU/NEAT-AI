/** Which workflow steps run code from the checked-out repository. */

export interface Step {
  id?: string;
  if?: string;
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  "continue-on-error"?: unknown;
}

/**
 * Command forms that execute code checked out from the pull request. Each is
 * anchored at a statement boundary so a command *name* quoted inside an
 * argument (e.g. a commit message mentioning `deno fmt`) is not mistaken for
 * an invocation.
 */
export const REPO_CODE_PATTERNS: RegExp[] = [
  // `./build.sh`, `scripts/foo.sh`, … — a script from the PR tree.
  /(?:^|[;&|(!])\s*\.{0,2}\/[\w./-]*\.(sh|bash)\b/m,
  // `bash script.sh` — but not `bash -n file` (parse only, no execution).
  /(?:^|[;&|(!])\s*(bash|sh|zsh)\s+\S*\.(sh|bash)\b/m,
  // Deno runs PR-controlled config (deno.json tasks, lint plugins, imports).
  /(?:^|[;&|(!])\s*deno\s/m,
  /(?:^|[;&|(!])\s*(npm|npx|node|pnpm|yarn|make|cargo|rustup)\s/m,
];

/** The one script the owner allows beside the push App's key (Issue #4673). */
export const PACKAGE_SCRIPT =
  "bash .github/scripts/ensure-ubuntu-security-floors.sh";

/** That script alone: nothing added to its command, and no environment. */
export function isPackageScript(step: Step): boolean {
  return step.run?.trim() === PACKAGE_SCRIPT && step.env === undefined;
}

export function stepRunsRepoCode(step: Step): boolean {
  if (typeof step.run !== "string" || isPackageScript(step)) return false;
  return REPO_CODE_PATTERNS.some((re) => re.test(step.run as string));
}
