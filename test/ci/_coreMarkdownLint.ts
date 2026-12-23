/**
 * NEAT-AI-core#1079 — `.github/workflows/markdown-lint.yml` runs the family's
 * one Markdown lint, NEAT-AI-core's composite action
 * `.github/actions/markdown-lint`. That action does the read-only checkout,
 * the exact Node pin with its runtime assert, and the exact markdownlint-cli2
 * install, so the job here carries none of those steps itself.
 */

/** Core's Markdown lint action, pinned to a full 40-character commit SHA. */
export const CORE_MARKDOWN_LINT =
  /^stSoftwareAU\/NEAT-AI-core\/\.github\/actions\/markdown-lint@[0-9a-f]{40}$/;

/** The steps of `markdown-lint.yml`'s job that call core's pinned action. */
export function coreMarkdownLintSteps<T extends { uses?: unknown }>(
  steps: T[],
): T[] {
  return steps.filter((step) =>
    typeof step.uses === "string" && CORE_MARKDOWN_LINT.test(step.uses)
  );
}
