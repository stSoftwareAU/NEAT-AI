/** The quality workflow uses one licence-independent CLI scanner. */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const WORKFLOW_PATH = ".github/workflows/quality.yml";

function mapping(value: unknown): Record<string, unknown> {
  assert(
    value !== null && typeof value === "object" && !Array.isArray(value),
    "expected a YAML mapping",
  );
  return value as Record<string, unknown>;
}

/** Walk parsed YAML so comments cannot masquerade as executable configuration. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap((
      [key, item],
    ) => [key, ...strings(item)]);
  }
  return [];
}

function validateScanner(source: string): void {
  const wf = mapping(parse(source));
  const jobs = mapping(wf.jobs);
  const values = strings(wf);
  assert(
    !values.some((v) =>
      v.includes("GITLEAKS_LICENSE") || v.includes("gitleaks_licence")
    ),
    "gitleaks licence references are forbidden",
  );
  assert(
    !values.some((v) => v.includes("gitleaks/gitleaks-action")),
    "licensed gitleaks action is forbidden",
  );
  const scanners: { job: string; step: Record<string, unknown> }[] = [];
  for (const [job, value] of Object.entries(jobs)) {
    const config = mapping(value);
    assert(Array.isArray(config.steps), `job ${job} must have readable steps`);
    for (const value of config.steps) {
      const step = mapping(value);
      if (
        typeof step.run === "string" && step.run.includes("gitleaks-scan.sh")
      ) {
        scanners.push({ job, step });
      }
    }
  }
  assertEquals(scanners.length, 1, "expected exactly one CLI scanner");
  const { job, step } = scanners[0];
  assertEquals(job, "quality", "scanner must run in the quality job");
  assertEquals(
    step.if,
    undefined,
    "CLI scanner must be unconditional within the quality job",
  );
  assertEquals(
    step["continue-on-error"],
    undefined,
    "scanner failures must fail the job",
  );
  assertEquals(
    String(step.run).trim().split(/\s+/),
    ["set", "-euo", "pipefail", "bash", "scripts/gitleaks-scan.sh", "."],
    "scanner command must invoke the CLI directly without conditional shell logic",
  );
  const env = mapping(step.env);
  assertEquals(
    env.BASE_SHA,
    "${{ github.event.pull_request.base.sha }}",
    "scanner needs the PR base endpoint",
  );
  assertEquals(
    env.HEAD_SHA,
    "${{ github.event.pull_request.head.sha }}",
    "scanner needs the PR head endpoint",
  );
}

const VALID = `
# GITLEAKS_LICENSE and gitleaks/gitleaks-action in comments are inert.
jobs:
  quality:
    steps:
      - name: Secret scan
        env:
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
          HEAD_SHA: \${{ github.event.pull_request.head.sha }}
        run: |
          set -euo pipefail
          bash scripts/gitleaks-scan.sh .
`;

Deno.test("single CLI scanner accepts parsed YAML and wrapped commands", () => {
  validateScanner(VALID);
  validateScanner(VALID.replace("bash scripts/", "bash\n          scripts/"));
  validateScanner(VALID.replace("run: |", "run: >-"));
  validateScanner(
    VALID.replace(
      "- name: Secret scan",
      "# comment block\n      # before the scanner\n      - name: Secret scan",
    ),
  );
  validateScanner(
    VALID.replace("name: Secret scan", "name: 'Licence independent scan'"),
  );
});

const INVALID: [string, string, string][] = [
  [
    "long whitespace with trailing command",
    VALID.replace(
      "gitleaks-scan.sh .",
      `gitleaks-scan.sh .${" ".repeat(100_000)}x`,
    ),
    "scanner command must invoke the CLI directly",
  ],
  [
    "conditional step",
    VALID.replace("- name:", "- if: success()\n        name:"),
    "CLI scanner must be unconditional",
  ],
  [
    "conditional shell",
    VALID.replace("bash scripts/", "false && bash scripts/"),
    "scanner command must invoke the CLI directly",
  ],
  [
    "duplicate scanner",
    VALID + "      - run: bash scripts/gitleaks-scan.sh .\n",
    "expected exactly one CLI scanner",
  ],
  [
    "no scanner",
    VALID.replace("gitleaks-scan.sh .", "other-scan.sh ."),
    "expected exactly one CLI scanner",
  ],
  [
    "licensed action",
    VALID + "      - uses: gitleaks/gitleaks-action@abc\n",
    "licensed gitleaks action is forbidden",
  ],
  [
    "folded licensed action",
    VALID + "      - uses: >-\n          gitleaks/gitleaks-action@abc\n",
    "licensed gitleaks action is forbidden",
  ],
  [
    "licence env",
    VALID.replace("BASE_SHA:", "GITLEAKS_LICENSE: unused\n          BASE_SHA:"),
    "gitleaks licence references are forbidden",
  ],
  [
    "licence expression",
    VALID.replace(
      "name: Secret scan",
      "name: \${{ secrets.GITLEAKS_LICENSE }}",
    ),
    "gitleaks licence references are forbidden",
  ],
  [
    "licence detection",
    VALID + "      - id: gitleaks_licence\n        run: echo unused\n",
    "gitleaks licence references are forbidden",
  ],
  [
    "missing base",
    VALID.replace("BASE_SHA:", "OTHER:"),
    "scanner needs the PR base endpoint",
  ],
  [
    "wrong head",
    VALID.replace("pull_request.head.sha", "pull_request.base.sha"),
    "scanner needs the PR head endpoint",
  ],
  [
    "ignored failure",
    VALID.replace("- name:", "- continue-on-error: true\n        name:"),
    "scanner failures must fail the job",
  ],
  [
    "wrong job",
    VALID.replace("  quality:", "  other:"),
    "scanner must run in the quality job",
  ],
  ["unreadable document", "[]", "expected a YAML mapping"],
  ["missing jobs", "name: quality", "expected a YAML mapping"],
  [
    "unreadable steps",
    "jobs: {quality: {steps: []}}",
    "expected exactly one CLI scanner",
  ],
];

for (const [name, source, message] of INVALID) {
  Deno.test(`single CLI scanner rejects ${name}`, () => {
    assertThrows(() => validateScanner(source), Error, message);
  });
}

Deno.test("quality.yml runs one unconditional CLI scanner with PR endpoints", async () => {
  validateScanner(await Deno.readTextFile(join(REPO_ROOT, WORKFLOW_PATH)));
});

Deno.test("quality.yml keeps secrets out of job-level env", async () => {
  const wf = mapping(
    parse(await Deno.readTextFile(join(REPO_ROOT, WORKFLOW_PATH))),
  );
  for (const [id, job] of Object.entries(mapping(wf.jobs))) {
    for (const value of Object.values(mapping(job).env ?? {})) {
      assert(
        !String(value).includes("secrets."),
        `${WORKFLOW_PATH} job ${id} exposes a secret at job level`,
      );
    }
  }
});
