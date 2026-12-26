/**
 * Issue #2762 — `.github/workflows/actionlint.yml` is the CI lint gate
 * for the `github-actions` bucket. It runs the standard GitHub Actions
 * linter (`actionlint`) on pull requests and manual dispatch so that workflow
 * regressions fail the build before they land.
 *
 * Without this gate, a regression in any other workflow file (e.g. a
 * mistyped expression, a missing `permissions:` block, an unpinned
 * third-party action) would only be discovered the next time that
 * workflow runs — long after the offending PR has merged.
 *
 * This test pins down the expected shape of the workflow so the gate
 * cannot be silently removed or downgraded:
 *
 *   1. The file exists at `.github/workflows/actionlint.yml`.
 *   2. It triggers on `pull_request` (the PR gate) but NOT on `push` —
 *      this is a checker, not a deploy/release workflow, so it must not
 *      re-run on push to the default branch (`Develop`) and duplicate the
 *      run that already gated the PR (Issue #3347).
 *   3. At least one job runs the `actionlint` binary (either via an
 *      action wrapper or by invoking the binary directly).
 *   4. It declares a read-only `contents: read` permission block so the
 *      job runs under least-privilege (consistent with the other lint
 *      workflows in this repo — see Issue #2706).
 *   5. A pinned actions-lock CLI verifies the lockfile online with the
 *      read-only job token, propagating failures.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/actionlint.yml");

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  if?: string | boolean;
  "continue-on-error"?: boolean;
}

interface Job {
  "runs-on"?: string;
  steps?: Step[];
  permissions?: Record<string, string>;
  "continue-on-error"?: boolean;
}

interface Workflow {
  name?: string;
  on?: unknown;
  permissions?: Record<string, string>;
  jobs?: Record<string, Job>;
}

async function readWorkflow(): Promise<Workflow> {
  const text = await Deno.readTextFile(WORKFLOW_PATH);
  return parse(text) as Workflow;
}

Deno.test("actionlint workflow file exists (Issue #2762)", async () => {
  const stat = await Deno.stat(WORKFLOW_PATH);
  assert(stat.isFile, `${WORKFLOW_PATH} must be a regular file`);
});

Deno.test(
  "actionlint workflow triggers on pull_request but not push (Issue #3347)",
  async () => {
    const wf = await readWorkflow();
    assert(wf.on, "actionlint workflow must declare an `on:` trigger");
    const triggers = wf.on as Record<string, unknown>;
    assert(
      "pull_request" in triggers,
      "actionlint workflow must trigger on pull_request (the PR gate)",
    );
    assert(
      !("push" in triggers),
      "actionlint is a checker, not a deploy workflow: it must NOT trigger " +
        "on push, so it does not duplicate the PR run on merge to Develop " +
        "(Issue #3347)",
    );
  },
);

// Translate a GitHub branch-filter glob into a RegExp using GitHub's
// semantics: `*` matches any run of characters except `/`, `**` matches any
// run of characters including `/`. This lets us assert on what the committed
// filter actually MATCHES rather than on the literal patterns written.
function branchGlobToRegExp(glob: string): RegExp {
  let out = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        out += ".*"; // `**` crosses path separators
        i++;
      } else {
        out += "[^/]*"; // `*` stops at `/`
      }
    } else if ("\\^$.|?+()[]{}".includes(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return new RegExp(out + "$");
}

function branchFilterMatches(branches: string[], branch: string): boolean {
  return branches.some((glob) => branchGlobToRegExp(glob).test(branch));
}

Deno.test(
  "actionlint workflow gate runs on milestone/* PRs (Issue #3359)",
  async () => {
    const wf = await readWorkflow();
    const triggers = wf.on as { pull_request?: { branches?: string[] } };
    const branches = triggers.pull_request?.branches;
    assert(
      Array.isArray(branches) && branches.length > 0,
      "actionlint pull_request trigger must declare a non-empty `branches` " +
        "filter",
    );
    // Milestone sub-issue PRs target a shared `milestone/<slug>` branch. A
    // bare `*` glob does not cross `/`, so the gate would skip those PRs and
    // they would merge into the milestone branch unchecked (Issue #3359).
    assert(
      branchFilterMatches(branches!, "milestone/example-slug"),
      "actionlint pull_request.branches must match milestone/<slug> branches " +
        "(add `milestone/*`) so the gate runs on milestone sub-issue PRs " +
        `(Issue #3359); got: ${JSON.stringify(branches)}`,
    );
  },
);

Deno.test(
  "actionlint workflow declares read-only contents permission (Issue #2762)",
  async () => {
    const wf = await readWorkflow();
    assert(
      wf.permissions,
      "actionlint workflow must declare a top-level `permissions:` block",
    );
    assertEquals(
      wf.permissions.contents,
      "read",
      "actionlint workflow must run under least-privilege contents: read",
    );
  },
);

Deno.test(
  "actionlint workflow invokes the actionlint linter (Issue #2762)",
  async () => {
    const wf = await readWorkflow();
    const jobs = wf.jobs ?? {};
    assert(
      Object.keys(jobs).length > 0,
      "actionlint workflow must declare at least one job",
    );
    let invokesActionlint = false;
    for (const job of Object.values(jobs)) {
      for (const step of job.steps ?? []) {
        const usesActionlint = (step.uses ?? "").toLowerCase().includes(
          "actionlint",
        );
        const runsActionlint = /\bactionlint\b/.test(step.run ?? "");
        if (usesActionlint || runsActionlint) {
          invokesActionlint = true;
        }
      }
    }
    assert(
      invokesActionlint,
      "actionlint workflow must include a step that runs actionlint " +
        "(either via an action wrapper or by invoking the binary directly)",
    );
  },
);

Deno.test(
  "actionlint workflow checks out the repository before linting (Issue #2762)",
  async () => {
    const wf = await readWorkflow();
    let checksOut = false;
    for (const job of Object.values(wf.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        if ((step.uses ?? "").startsWith("actions/checkout@")) {
          checksOut = true;
        }
      }
    }
    assert(
      checksOut,
      "actionlint workflow must check out the repository so the linter " +
        "can read the workflow files under .github/workflows/",
    );
  },
);

// Validate the parsed workflow contract, including failure propagation.
function lockVerificationErrors(wf: Workflow): string[] {
  const errors: string[] = [];
  const job = wf.jobs?.actionlint;
  const steps = job?.steps ?? [];
  const install = steps.findIndex((step) =>
    step.run?.trim() ===
      "gh extension install github/gh-actions-lock --pin v0.5.1"
  );
  const verify = steps.findIndex((step) =>
    step.run?.trim() ===
      "gh actions-lock --verify --no-narrow --ignore-local-actions"
  );
  if (install < 0) errors.push("pinned installation missing");
  if (verify < 0) errors.push("full-directory online verification missing");
  if (install >= 0 && verify >= 0 && install >= verify) {
    errors.push("installation must precede verification");
  }
  const permissions = job?.permissions ?? wf.permissions;
  if (JSON.stringify(permissions) !== JSON.stringify({ contents: "read" })) {
    errors.push("verification requires contents: read only");
  }
  if (job?.["continue-on-error"]) errors.push("job must propagate failures");
  for (const index of [install, verify]) {
    if (index < 0) continue;
    const step = steps[index];
    if (step.env?.GH_TOKEN !== "${{ github.token }}") {
      errors.push("tool step requires the read-only job token");
    }
    if (step.if !== undefined || step["continue-on-error"]) {
      errors.push("tool step must run and propagate failures");
    }
  }
  return errors;
}

const LOCK_WORKFLOW = `
permissions: { contents: read }
jobs:
  actionlint:
    steps:
      - run: gh extension install github/gh-actions-lock --pin v0.5.1
        env: { GH_TOKEN: "\${{ github.token }}" }
      - run: |
          gh actions-lock --verify --no-narrow --ignore-local-actions
        env: { GH_TOKEN: "\${{ github.token }}" }
`;

Deno.test("actions lock verification accepts block and folded YAML commands", () => {
  for (
    const source of [
      LOCK_WORKFLOW,
      LOCK_WORKFLOW.replace("run: |", "run: >-").replace(
        "gh actions-lock --verify --no-narrow",
        "gh actions-lock --verify\n          --no-narrow",
      ),
    ]
  ) {
    assertEquals(lockVerificationErrors(parse(source) as Workflow), []);
  }
});

Deno.test("actions lock verification rejects missing or weakened protection", () => {
  const cases: [string, (wf: Workflow) => void, string][] = [
    ["SHA preservation policy missing", (wf) => {
      wf.jobs!.actionlint.steps![1].run =
        "gh actions-lock --verify --ignore-local-actions";
    }, "full-directory online verification missing"],
    ["local action policy missing", (wf) => {
      wf.jobs!.actionlint.steps![1].run =
        "gh actions-lock --verify --no-narrow";
    }, "full-directory online verification missing"],
    ["masked exit status", (wf) => {
      wf.jobs!.actionlint.steps![1].run += " || true";
    }, "full-directory online verification missing"],
    ["missing install", (wf) => {
      wf.jobs!.actionlint.steps!.shift();
    }, "pinned installation missing"],
    ["floating version", (wf) => {
      wf.jobs!.actionlint.steps![0].run =
        "gh extension install github/gh-actions-lock";
    }, "pinned installation missing"],
    ["offline only", (wf) => {
      wf.jobs!.actionlint.steps![1].run =
        "gh actions-lock --verify-local --no-narrow --ignore-local-actions";
    }, "full-directory online verification missing"],
    ["scoped verification", (wf) => {
      wf.jobs!.actionlint.steps![1].run += " .github/workflows/actionlint.yml";
    }, "full-directory online verification missing"],
    ["missing verify", (wf) => {
      wf.jobs!.actionlint.steps!.pop();
    }, "full-directory online verification missing"],
    ["wrong order", (wf) => {
      wf.jobs!.actionlint.steps!.reverse();
    }, "installation must precede verification"],
    ["write token", (wf) => {
      wf.permissions = { contents: "write" };
    }, "verification requires contents: read only"],
    ["extra permission", (wf) => {
      wf.permissions!.actions = "write";
    }, "verification requires contents: read only"],
    ["job override", (wf) => {
      wf.jobs!.actionlint.permissions = {};
    }, "verification requires contents: read only"],
    ["job ignores failure", (wf) => {
      wf.jobs!.actionlint["continue-on-error"] = true;
    }, "job must propagate failures"],
  ];
  for (const index of [0, 1]) {
    cases.push(
      [`missing token ${index}`, (wf) => {
        delete wf.jobs!.actionlint.steps![index].env;
      }, "tool step requires the read-only job token"],
      [`boolean false condition ${index}`, (wf) => {
        wf.jobs!.actionlint.steps![index].if = false;
      }, "tool step must run and propagate failures"],
      [`conditional step ${index}`, (wf) => {
        wf.jobs!.actionlint.steps![index].if = "false";
      }, "tool step must run and propagate failures"],
      [`ignored failure ${index}`, (wf) => {
        wf.jobs!.actionlint.steps![index]["continue-on-error"] = true;
      }, "tool step must run and propagate failures"],
    );
  }
  for (const [name, change, expected] of cases) {
    const wf = parse(LOCK_WORKFLOW) as Workflow;
    assertEquals(lockVerificationErrors(wf), [], `${name}: allowed control`);
    change(wf);
    assert(lockVerificationErrors(wf).includes(expected), name);
  }
});

Deno.test("actionlint workflow verifies actions.lock online with a read-only token", async () => {
  assertEquals(lockVerificationErrors(await readWorkflow()), []);
});
