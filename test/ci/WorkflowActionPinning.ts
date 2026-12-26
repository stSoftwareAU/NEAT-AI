/**
 * Issue #2696 — every GitHub Actions `uses:` reference in
 * `.github/workflows/*.y*ml` must pin to a 40-character commit SHA rather than
 * a moving ref such as `@vN`, `@master`, `@main`, or `@HEAD`.
 *
 * Version tags are mutable: an action maintainer (or compromised account) can
 * re-tag `v4` to point at a malicious commit. Pinning to a 40-char SHA removes
 * that risk entirely. `publish.yml` runs with `id-token: write` and
 * `quality.yml` / `update-package-version.yml` expose `secrets.ACTIONS_PUSH`,
 * so a compromised action could exfiltrate those credentials or push tampered
 * code.
 *
 * This test scans every workflow file and asserts that each pinned action is
 * a 40-character lowercase hex SHA and carries a nearby comment naming the
 * resolved tag (so reviewers can verify provenance).
 *
 * Issue #3608 — local composite actions under `.github/actions/` are scanned
 * too. They run inside the same jobs and pin the same third-party actions, so
 * moving a `uses:` there must not move it out of this gate. Local `./…`
 * references are exempt by construction: they carry no `@ref`, so
 * `extractUses` never returns them.
 *
 * Issue #4404 — path-form references (reusable workflows, actions in a
 * subdirectory) are held to the same rule, first-party ones included, and a
 * remote reference `extractUses` cannot read fails rather than passing
 * unchecked.
 */

import { assert, assertEquals, assertMatch } from "@std/assert";
import { parse } from "@std/yaml";
import { fromFileUrl, join } from "@std/path";
import { extractUses } from "./ShellcheckWorkflowPinning.ts";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const WORKFLOWS_DIR = join(REPO_ROOT, ".github/workflows");
const ACTIONS_DIR = join(REPO_ROOT, ".github/actions");

/** Every workflow file plus every local composite action definition. */
async function listActionYamlFiles(): Promise<string[]> {
  const paths: string[] = [];
  for await (const entry of Deno.readDir(WORKFLOWS_DIR)) {
    if (!entry.isFile) continue;
    if (!/\.ya?ml$/.test(entry.name)) continue;
    paths.push(join(WORKFLOWS_DIR, entry.name));
  }
  const candidates: string[] = [];
  for await (const entry of Deno.readDir(ACTIONS_DIR)) {
    if (!entry.isDirectory) continue;
    candidates.push(
      join(ACTIONS_DIR, entry.name, "action.yml"),
      join(ACTIONS_DIR, entry.name, "action.yaml"),
    );
  }
  const stats = await Promise.all(
    candidates.map((path) => Deno.stat(path).catch(() => null)),
  );
  candidates.forEach((path, i) => {
    if (stats[i]?.isFile) paths.push(path);
  });
  paths.sort();
  return paths;
}

async function readAllWorkflows(): Promise<
  { name: string; source: string }[]
> {
  const files = await listActionYamlFiles();
  const reads = files.map(async (path) => ({
    name: path.slice(REPO_ROOT.length),
    source: await Deno.readTextFile(path),
  }));
  return await Promise.all(reads);
}

/**
 * Every remote `uses:` value in a workflow that `extractUses` cannot read as
 * `<action>@<ref>`. The YAML is parsed and every `uses` string walked, so flow
 * mappings, folded scalars and other shapes the line matcher misses are
 * reported rather than passing unchecked (Issue #4404). Local `./` references
 * are dropped, as `extractUses` drops them.
 */
function unreadUses(source: string): string[] {
  const readable = new Set(
    extractUses(source).map((r) => `${r.action}@${r.ref}`),
  );
  const values: string[] = [];
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) collect(item);
      return;
    }
    if (node !== null && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "uses" && typeof value === "string") {
          values.push(value);
        } else {
          collect(value);
        }
      }
    }
  };
  collect(parse(source));
  return values.filter((value) =>
    !value.startsWith("./") && !readable.has(value)
  );
}

const UNREADABLE_CASES: [string, string, string[]][] = [
  [
    "flow mapping step",
    "steps:\n  - { uses: foo/bar@v1 }\n",
    ["foo/bar@v1"],
  ],
  [
    "folded scalar with the ref on the next line",
    "steps:\n  - uses: >-\n      foo/bar@v1\n",
    ["foo/bar@v1"],
  ],
  [
    "docker:// reference",
    "steps:\n  - uses: docker://alpine:3\n",
    ["docker://alpine:3"],
  ],
  [
    "remote reference with no @ref",
    "steps:\n  - uses: foo/bar\n",
    ["foo/bar"],
  ],
];

const READABLE_CASES: [string, string][] = [
  ["block plain", "steps:\n  - uses: foo/bar@abc123\n"],
  ["double-quoted", `steps:\n  - uses: "foo/bar@abc123"\n`],
  ["single-quoted", `steps:\n  - uses: 'foo/bar@abc123'\n`],
  [
    "path-form reusable workflow",
    "jobs:\n  x:\n    uses: owner/repo/.github/workflows/x.yml@abc123\n",
  ],
  ["trailing comment", "steps:\n  - uses: foo/bar@abc123 # foo/bar@v1\n"],
  ["local ./ reference", "steps:\n  - uses: ./.github/actions/setup-neat\n"],
];

Deno.test(
  "unreadUses reports remote references extractUses cannot read (Issue #4404)",
  () => {
    for (const [name, source, expected] of UNREADABLE_CASES) {
      assertEquals(unreadUses(source), expected, name);
    }
  },
);

Deno.test(
  "unreadUses passes block-form, path-form and local references (Issue #4404)",
  () => {
    for (const [name, source] of READABLE_CASES) {
      assertEquals(unreadUses(source), [], name);
    }
  },
);

Deno.test(
  "every workflow `uses:` is pinned to a 40-char commit SHA (Issue #2696)",
  async () => {
    const workflows = await readAllWorkflows();
    assert(workflows.length > 0, "expected at least one workflow file");

    for (const { name, source } of workflows) {
      assertEquals(
        unreadUses(source),
        [],
        `${name}: a \`uses:\` value cannot be read by extractUses, so its pin was not checked`,
      );
      const refs = extractUses(source);
      for (const r of refs) {
        assert(
          r.ref !== "master" && r.ref !== "main" && r.ref !== "HEAD",
          `${name}: ${r.action} pinned to moving ref '${r.ref}' on line ${r.line}`,
        );
        assert(
          !/^v?\d+(\.\d+)*$/.test(r.ref),
          `${name}: ${r.action} pinned to mutable tag '${r.ref}' on line ${r.line} — use a 40-char commit SHA instead`,
        );
        assertMatch(
          r.ref,
          /^[0-9a-f]{40}$/,
          `${name}: ${r.action} must be pinned to a 40-char commit SHA on line ${r.line}, got '${r.ref}'`,
        );
      }
    }
  },
);

Deno.test(
  "every pinned workflow action records the resolved tag in a nearby comment (Issue #2696)",
  async () => {
    const workflows = await readAllWorkflows();
    for (const { name, source } of workflows) {
      const lines = source.split("\n");
      const refs = extractUses(source);
      for (const r of refs) {
        // Accept either a same-line trailing comment (e.g. `@sha # owner/repo@v1`)
        // or a comment on one of the few preceding lines naming the action.
        const sameLine = lines[r.line - 1] ?? "";
        // Accept a trailing `# owner/repo@v1` form OR a bare `# v1.2.3` tag.
        const hasTrailingComment =
          /#\s*[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@\S+/.test(sameLine) ||
          /#\s*v?\d+(\.\d+)*(\S*)?\s*$/.test(sameLine);

        // Tags belong to the repository, so a path-form action may be named by `owner/repo` alone (Issue #4404).
        const repo = r.action.split("/").slice(0, 2).join("/");
        let hasPrecedingComment = false;
        for (let i = r.line - 2; i >= 0 && i >= r.line - 5; i--) {
          const prev = lines[i] ?? "";
          if (
            prev.includes(`# ${repo}@`) || prev.includes(`# ${r.action}@`)
          ) {
            hasPrecedingComment = true;
            break;
          }
        }

        assert(
          hasTrailingComment || hasPrecedingComment,
          `${name}: expected a '# ${repo}@<tag>' comment near line ${r.line} so reviewers can resolve the SHA`,
        );
      }
    }
  },
);
