/**
 * Issue #3607 — `.github/workflows/quality.yml` must not run PR-controlled
 * code in the same job that holds the push App's key.
 *
 * `persist-credentials: false` (Issue #2727) keeps the token out of
 * `.git/config`, but steps within one job share the workspace, `$GITHUB_ENV`
 * and `$GITHUB_PATH`. A same-repo PR that edits `build.sh` can therefore
 * prepend a directory to `$GITHUB_PATH` and plant a `git` shim, or write a
 * repo-local git config/hook, and the later push step then executes it with
 * the credential in its environment.
 *
 * The fix splits the workflow: a first job runs the PR-controlled checks with
 * only the default `GITHUB_TOKEN` and uploads the fmt/lint diff as an
 * artefact; a second job checks out fresh, hands that patch to NEAT-AI-core's
 * shared push as data, and is the only place the push App's secrets appear.
 *
 * One script is allowed beside the key (owner, Issue #4673): the package script
 * that brings the runner up to its security fixes, which only helps the machine
 * it runs on. It is given no credential, and CODEOWNERS covers it like the
 * workflow. Nothing else from the PR tree may run there.
 *
 * These are "what" tests: they parse the committed workflow YAML and assert on
 * the resulting job/credential topology.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";
import {
  isPackageScript,
  PACKAGE_SCRIPT,
  type Step,
  stepRunsRepoCode,
} from "./_repositoryCode.ts";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const WORKFLOW_PATH = ".github/workflows/quality.yml";

interface Job {
  env?: Record<string, string>;
  steps?: Step[];
}

interface Workflow {
  jobs?: Record<string, Job>;
}

async function readWorkflow(): Promise<Workflow> {
  const text = await Deno.readTextFile(join(REPO_ROOT, WORKFLOW_PATH));
  return parse(text) as Workflow;
}

function jobRunsRepoCode(job: Job): boolean {
  return (job.steps ?? []).some(stepRunsRepoCode);
}

/** True when the push App's secrets are reachable anywhere in the job. */
function jobExposesKey(job: Job): boolean {
  return /secrets\.ACTIONS_PUSH/.test(JSON.stringify(job));
}

function jobEntries(wf: Workflow): [string, Job][] {
  return Object.entries(wf.jobs ?? {});
}

Deno.test(
  "quality.yml: no job both runs PR-controlled code and holds the push App's key (Issue #3607)",
  async () => {
    const wf = await readWorkflow();
    const offenders = jobEntries(wf)
      .filter(([, job]) => jobExposesKey(job) && jobRunsRepoCode(job))
      .map(([id, job]) => {
        const steps = (job.steps ?? [])
          .filter(stepRunsRepoCode)
          .map((s) => `      - ${s.name ?? s.run?.trim().split("\n")[0]}`)
          .join("\n");
        return `  job "${id}" runs:\n${steps}`;
      });

    assert(
      offenders.length === 0,
      `${WORKFLOW_PATH} runs PR-controlled code in a job that holds ` +
        "the push App's key. Steps in one job share $GITHUB_PATH, " +
        "$GITHUB_ENV and the workspace, so PR-controlled code can plant a " +
        "shim the later push step executes with the key in scope. Split the " +
        "PR-controlled steps into a job that carries no key.\n" +
        offenders.join("\n"),
    );
  },
);

Deno.test(
  "quality.yml: no checkout fetches with the push App's key (Issue #3607)",
  async () => {
    const wf = await readWorkflow();
    const checkouts = jobEntries(wf).flatMap(([id, job]) =>
      (job.steps ?? [])
        .filter((s) =>
          typeof s.uses === "string" &&
          s.uses.startsWith("actions/checkout@")
        )
        .map((s) => ({ id, step: s }))
    );

    assert(
      checkouts.length > 0,
      `${WORKFLOW_PATH} expected at least one actions/checkout step`,
    );

    for (const { id, step } of checkouts) {
      const token = String(step.with?.token ?? "");
      assert(
        !/secrets\.ACTIONS_PUSH/.test(token),
        `${WORKFLOW_PATH} job "${id}" step "${step.name ?? "<unnamed>"}" ` +
          "fetches with the push App's key. The fetch only needs read " +
          "access, which the default GITHUB_TOKEN already provides; only the " +
          "push step takes the key.",
      );
    }
  },
);

Deno.test(
  "quality.yml: the key-holding job executes no checked-out repository code (Issue #3607)",
  async () => {
    const wf = await readWorkflow();
    const keyJobs = jobEntries(wf).filter(([, job]) => jobExposesKey(job));
    assert(
      keyJobs.length === 1,
      `${WORKFLOW_PATH} must expose the push App's key in exactly one job; ` +
        `found ${keyJobs.length}`,
    );

    // The key's job may only check out and call core's push, which collects the
    // patch artefact. Any other action runs third-party code beside the key.
    const ALLOWED_ACTIONS = [
      "actions/checkout@",
      "stSoftwareAU/NEAT-AI-core/.github/actions/bot-push@",
    ];

    const [id, job] = keyJobs[0];
    for (const step of job.steps ?? []) {
      if (typeof step.uses === "string") {
        assert(
          ALLOWED_ACTIONS.some((a) => step.uses!.startsWith(a)),
          `${WORKFLOW_PATH} job "${id}" uses "${step.uses}" beside the key. ` +
            `Only ${ALLOWED_ACTIONS.join(", ")} are permitted in this job.`,
        );
      }
      assert(
        !stepRunsRepoCode(step),
        `${WORKFLOW_PATH} job "${id}" step "${step.name ?? "<unnamed>"}" ` +
          "executes code from the checked-out PR tree while holding the key.",
      );
    }
  },
);

Deno.test(
  "quality.yml: only the package script is exempt, and only on its own (Issue #4673)",
  () => {
    assert(!stepRunsRepoCode({ run: PACKAGE_SCRIPT }));
    for (
      const step of [
        { run: "bash .github/scripts/another.sh" },
        { run: `${PACKAGE_SCRIPT} && ./build.sh` },
        { run: `${PACKAGE_SCRIPT}\n./build.sh` },
        { run: "cargo update" },
        { run: "set -e\nrustup toolchain install" },
        {
          run: PACKAGE_SCRIPT,
          env: { KEY: "${{ secrets.ACTIONS_PUSH_APP_PRIVATE_KEY }}" },
        },
      ]
    ) {
      assert(stepRunsRepoCode(step), `must still be refused: ${step.run}`);
    }
  },
);

Deno.test(
  "quality.yml: the key-holding job updates the runner's packages straight after its checkout (Issue #4673)",
  async () => {
    const wf = await readWorkflow();
    const [, job] = jobEntries(wf).filter(([, j]) => jobExposesKey(j))[0];
    const steps = job.steps ?? [];
    assert(steps[0]?.uses?.startsWith("actions/checkout@"));
    assert(
      steps[1] !== undefined && isPackageScript(steps[1]),
      `the step after the checkout must be exactly: ${PACKAGE_SCRIPT}`,
    );
  },
);

Deno.test(
  "quality.yml: the key-holding job derives its push branch from the github context, not from the PR-code job (Issue #3607)",
  async () => {
    const wf = await readWorkflow();
    const [id, job] = jobEntries(wf).filter(([, j]) => jobExposesKey(j))[0];

    // The upstream job runs PR-controlled code and can write arbitrary values
    // to `$GITHUB_OUTPUT`. Anything the push job feeds to git must therefore
    // come from the github context and be re-validated locally.
    for (const step of job.steps ?? []) {
      const inputs = { ...step.env, ...step.with };
      for (const [key, value] of Object.entries(inputs)) {
        assert(
          !/needs\./.test(String(value)),
          `${WORKFLOW_PATH} job "${id}" step "${step.name ?? "<unnamed>"}" ` +
            `value "${key}" is taken from another job's outputs. That job runs ` +
            "PR-controlled code and can write arbitrary values to " +
            "$GITHUB_OUTPUT — derive the value from the github context and " +
            "re-validate it here instead.",
        );
      }
    }

    // …and it must still re-run the protected-branch guard before pushing.
    const body = (job.steps ?? []).map((s) => s.run ?? "").join("\n");
    assert(
      /PROTECTED_BRANCHES/.test(body),
      `${WORKFLOW_PATH} job "${id}" must re-run the protected-branch guard ` +
        "so a push can never target Develop/main/master.",
    );
  },
);

Deno.test("quality.yml isolates PR head checkout from manual runs", async () => {
  const workflow = await readWorkflow();
  const checkouts =
    workflow.jobs?.quality.steps?.filter((step) =>
      step.uses?.startsWith("actions/checkout@")
    ) ?? [];
  assertEquals(checkouts.length, 2);
  const pr = checkouts.find((step) =>
    step.if === "github.event_name == 'pull_request'"
  );
  const manual = checkouts.find((step) =>
    step.if === "github.event_name == 'workflow_dispatch'"
  );
  assert(pr && manual);
  assertEquals(pr.with?.ref, "${{ github.event.pull_request.head.sha }}");
  // The default checkout uses the revision that triggered the dispatch.
  assertEquals(manual.with?.ref, undefined);
  for (const checkout of checkouts) {
    assertEquals(checkout.with?.["fetch-depth"], 0);
    assertEquals(checkout.with?.["persist-credentials"], false);
  }
});
