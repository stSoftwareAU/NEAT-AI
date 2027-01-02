/**
 * Issue #4679: CI writers push only with a short-lived GitHub App token, never
 * the shared `ACTIONS_PUSH` PAT, and never fall back to another credential.
 *
 * The core workflow pinned in `deno-pin-sync.yml` still has a fallback to
 * GITHUB_TOKEN until NEAT-AI-core#1161 ships. It is kept out of reach: the sync
 * needs a job that has already minted the App's token.
 *
 * `auditCredentials` reads a parsed workflow or composite action and lists every
 * way it breaks that rule. The fixtures are the committed workflows with one
 * change each.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { parse } from "@std/yaml";
import { holdsWrite, type Permissions } from "./_permissions.ts";
import { type Step, stepRunsRepoCode } from "./_repositoryCode.ts";

const GITHUB_DIR = fromFileUrl(new URL("../../.github/", import.meta.url));

const CLIENT_ID = "ACTIONS_PUSH_APP_CLIENT_ID";
const PRIVATE_KEY = "ACTIONS_PUSH_APP_PRIVATE_KEY";
const APP_SECRETS = [CLIENT_ID, PRIVATE_KEY];
const ALLOWED_SECRETS = [...APP_SECRETS, "CODECOV_TOKEN", "GITHUB_TOKEN"];

const BOT_PUSH = "stSoftwareAU/NEAT-AI-core/.github/actions/bot-push"
  .toLowerCase();
const APP_TOKEN = "actions/create-github-app-token";
const CREATE_PR = "peter-evans/create-pull-request";
const PIN_SYNC =
  "stSoftwareAU/NEAT-AI-core/.github/workflows/deno-pin-sync.yml@";

/** The inputs of each action that may take the App's secrets. */
const CONSUMERS: Record<string, Record<string, string>> = {
  [BOT_PUSH]: {
    "app-client-id": CLIENT_ID,
    "app-private-key": PRIVATE_KEY,
  },
  [APP_TOKEN]: { "client-id": CLIENT_ID, "private-key": PRIVATE_KEY },
};

interface Job {
  uses?: string;
  if?: string;
  needs?: string | string[];
  steps?: Step[];
  secrets?: Record<string, string> | string;
  permissions?: Permissions;
  environment?: unknown;
  "continue-on-error"?: unknown;
}

interface Workflow {
  on?: unknown;
  env?: Record<string, string>;
  permissions?: Permissions;
  jobs?: Record<string, Job>;
  runs?: { steps?: Step[] };
}

const expression = (secret: string) => `\${{ secrets.${secret} }}`;

/** `uses` without its ref, lower-cased as GitHub compares it. */
const actionOf = (step: Step) => (step.uses ?? "").split("@")[0].toLowerCase();

/** Every string under `value`, with the path of keys that leads to it. */
function strings(
  value: unknown,
  path: string[] = [],
): { path: string[]; text: string }[] {
  if (typeof value === "string") return [{ path, text: value }];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    strings(child, [...path, key])
  );
}

/** Secret names read by the expressions in `text`; "" for an unnamed read. */
function secretsRead(text: string, isCondition: boolean): string[] {
  const expressions = isCondition
    ? [text]
    : [...text.matchAll(/\$\{\{((?:'[^']*'|[^'])*?)\}\}/g)].map((m) => m[1]);
  return expressions.flatMap((body) =>
    [
      ...body.replaceAll(/'[^']*'/g, "''").matchAll(
        /(?<![\w.-])secrets\b(?:\s*\.\s*([\w-]+))?/gi,
      ),
    ].map((m) => (m[1] ?? "").toUpperCase())
  );
}

function allSecretsRead(value: unknown): string[] {
  return strings(value).flatMap(({ path, text }) =>
    secretsRead(text, path.at(-1) === "if")
  );
}

const mintsToken = (job: Job | undefined) =>
  job?.steps?.some((step) => actionOf(step) === APP_TOKEN) ?? false;

/** True when `path` is an input that may take `secret`. */
function mayTake(wf: Workflow, path: string[], secret: string): boolean {
  const [top, jobId, section, index, block, input] = path;
  if (top !== "jobs") return false;
  const job = wf.jobs![jobId];
  if (section === "secrets") {
    return path.length === 4 && index === secret &&
      (job.uses ?? "").startsWith(PIN_SYNC);
  }
  if (section !== "steps" || block !== "with" || path.length !== 6) {
    return false;
  }
  return CONSUMERS[actionOf(job.steps![Number(index)])]?.[input] === secret;
}

function auditStep(steps: Step[], index: number, where: string): string[] {
  const step = steps[index];
  const problems: string[] = [];
  const action = actionOf(step);
  const inputs = step.with ?? {};
  if (action === BOT_PUSH) {
    if ("push-pat" in inputs) problems.push(`${where} sets push-pat`);
    if (inputs["allow-github-token"] !== "false") {
      problems.push(`${where} may fall back to GITHUB_TOKEN`);
    }
  } else if (action === APP_TOKEN) {
    if (inputs.repositories !== "NEAT-AI") {
      problems.push(`${where} must name repositories: NEAT-AI`);
    }
    for (const key of ["owner", "skip-token-revoke"]) {
      if (key in inputs) problems.push(`${where} sets ${key}`);
    }
    const asked = Object.entries(inputs)
      .filter(([key]) => key.startsWith("permission-"))
      .map(([key, value]) => `${key}: ${value}`)
      .sort().join(", ");
    const needed = steps.some((s) => actionOf(s) === CREATE_PR)
      ? "permission-contents: write, permission-pull-requests: write"
      : "permission-contents: write";
    if (asked !== needed) {
      problems.push(`${where} asks for the wrong permissions: ${asked}`);
    }
  } else if (action === CREATE_PR) {
    const minted = steps.slice(0, index)
      .filter((s) => actionOf(s) === APP_TOKEN)
      .map((s) => `\${{ steps.${s.id}.outputs.token }}`);
    if (!minted.includes(String(inputs.token))) {
      problems.push(`${where} token is not from an earlier App token step`);
    }
  } else {
    return problems;
  }
  for (const key of ["if", "continue-on-error"] as const) {
    if (key in step) problems.push(`${where} has ${key}`);
  }
  return problems;
}

/** Every way `parsed` breaks the credential rules; empty when it keeps them. */
function auditCredentials(parsed: unknown): string[] {
  const wf = parsed as Workflow;
  const problems: string[] = [];

  for (const { path, text } of strings(wf)) {
    const at = path.join(".");
    for (const name of secretsRead(text, path.at(-1) === "if")) {
      if (!ALLOWED_SECRETS.includes(name)) {
        problems.push(`${at} reads ${name || "an unnamed secret"}`);
      } else if (
        APP_SECRETS.includes(name) && !mayTake(wf, path, name)
      ) {
        problems.push(`${at} may not take ${name}`);
      }
    }
  }

  const mustBeGiven = (
    given: Record<string, unknown>,
    inputs: Record<string, string>,
    where: string,
  ) => {
    for (const [input, secret] of Object.entries(inputs)) {
      if (given[input] !== expression(secret)) {
        problems.push(
          `${where} must be given ${input}: ${expression(secret)}`,
        );
      }
    }
  };

  const jobs: [string, Job][] = wf.runs
    ? [["runs", wf.runs]]
    : Object.entries(wf.jobs ?? {});
  for (const [id, job] of jobs) {
    if (job.secrets === "inherit") {
      problems.push(`${id} inherits an unnamed set of secrets`);
    }
    if ((job.uses ?? "").startsWith(PIN_SYNC)) {
      const given = typeof job.secrets === "object" ? job.secrets : {};
      mustBeGiven(
        given,
        Object.fromEntries(APP_SECRETS.map((s) => [s, s])),
        id,
      );
      if (
        ![job.needs ?? []].flat().some((need) => mintsToken(wf.jobs![need]))
      ) {
        problems.push(`${id} needs no job that mints the App's token`);
      }
      // `always()` or `!failure()` would run past a failed gate.
      if ("if" in job) problems.push(`${id} job has if`);
    }
    const steps = job.steps ?? [];
    let guarded = false;
    for (const [index, step] of steps.entries()) {
      const where = `${id} step "${step.name ?? index}"`;
      const action = actionOf(step);
      problems.push(...auditStep(steps, index, where));
      if (CONSUMERS[action]) {
        mustBeGiven(step.with ?? {}, CONSUMERS[action], where);
      }
      guarded ||= [BOT_PUSH, APP_TOKEN, CREATE_PR].includes(action);
    }
    if (guarded) {
      for (const key of ["continue-on-error", "environment"] as const) {
        if (key in job) problems.push(`${id} job has ${key}`);
      }
    }
    if (
      allSecretsRead(steps).some((name) => APP_SECRETS.includes(name)) &&
      holdsWrite(job.permissions ?? wf.permissions)
    ) {
      problems.push(`${id} holds a write scope beside the App's key`);
    }
  }
  return problems;
}

function readYaml(path: string): Workflow {
  return parse(Deno.readTextFileSync(join(GITHUB_DIR, path))) as Workflow;
}

const WORKFLOWS: Record<string, Workflow> = Object.fromEntries(
  [...Deno.readDirSync(join(GITHUB_DIR, "workflows"))]
    .filter((entry) => /\.ya?ml$/.test(entry.name))
    .map((entry) => [entry.name, readYaml(`workflows/${entry.name}`)]),
);

const ACTIONS: Record<string, Workflow> = Object.fromEntries(
  [...Deno.readDirSync(join(GITHUB_DIR, "actions"))]
    .filter((entry) => entry.isDirectory)
    .map((entry) => [
      entry.name,
      readYaml(`actions/${entry.name}/action.yml`),
    ]),
);

Deno.test("every workflow and local action keeps the credential rules (Issue #4679)", () => {
  const problems = Object.entries({ ...WORKFLOWS, ...ACTIONS }).flatMap(
    ([name, wf]) => auditCredentials(wf).map((p) => `${name}: ${p}`),
  );
  assertEquals(problems, []);
});

function stepUsing(wf: Workflow, job: string, action: string): Step {
  const step = wf.jobs![job].steps!.find((s) => actionOf(s) === action);
  assert(step, `${job} has no ${action} step`);
  return step;
}

const push = (wf: Workflow) => stepUsing(wf, "update-version", BOT_PUSH);
const mint = (wf: Workflow) => stepUsing(wf, "open-pull-request", APP_TOKEN);
const raise = (wf: Workflow) => stepUsing(wf, "open-pull-request", CREATE_PR);
const opener = (wf: Workflow) => wf.jobs!["open-pull-request"];
const pinSync = (wf: Workflow) => wf.jobs!["deno-pin-sync"];
const gate = (wf: Workflow) => wf.jobs!["push-credentials"];
const gateMint = (wf: Workflow) => stepUsing(wf, "push-credentials", APP_TOKEN);

const BUMP = "update-package-version.yml";
const DENO = "deno-outdated.yml";
const CARGO = "cargo-upgrade.yml";
const PIN = "deno-pin-sync.yml";

type Change = (wf: Workflow) => void;

const setEnv = (value: string): Change => (wf) => {
  push(wf).env = { VALUE: value };
};

const BREAKS: [string, string, string, Change][] = [
  ["the shared token as push-pat", BUMP, "reads ACTIONS_PUSH", (wf) => {
    push(wf).with!["push-pat"] = expression("ACTIONS_PUSH");
  }],
  ["any push-pat", BUMP, "sets push-pat", (wf) => {
    push(wf).with!["push-pat"] = "";
  }],
  [
    "a lower-case name",
    BUMP,
    "reads ACTIONS_PUSH",
    setEnv(expression("actions_push")),
  ],
  [
    "another secret over several lines",
    BUMP,
    "reads OTHER",
    setEnv("${{\n  secrets\n  .OTHER\n}}"),
  ],
  ["a secret read by an if", BUMP, "reads ACTIONS_PUSH", (wf) => {
    wf.jobs!["update-version"].if = "secrets.ACTIONS_PUSH != ''";
  }],
  [
    "a bracket read",
    BUMP,
    "an unnamed secret",
    setEnv("${{ secrets['ACTIONS_PUSH'] }}"),
  ],
  [
    "every secret as JSON",
    BUMP,
    "an unnamed secret",
    setEnv("${{ toJSON(secrets) }}"),
  ],
  ["inherited secrets", PIN, "inherits an unnamed set", (wf) => {
    pinSync(wf).secrets = "inherit";
  }],
  ["the ACTIONS_PUSH line back", PIN, "reads ACTIONS_PUSH", (wf) => {
    (pinSync(wf).secrets as Record<string, string>).ACTIONS_PUSH = expression(
      "ACTIONS_PUSH",
    );
  }],
  [
    "the App key in env",
    BUMP,
    `may not take ${PRIVATE_KEY}`,
    setEnv(expression(PRIVATE_KEY)),
  ],
  ["the App key in a script", BUMP, `may not take ${PRIVATE_KEY}`, (wf) => {
    push(wf).run = `echo "${expression(PRIVATE_KEY)}"`;
  }],
  ["the App key in another action", DENO, "may not take", (wf) => {
    mint(wf).uses = "attacker/action@main";
  }],
  ["the App's secrets swapped", BUMP, `may not take ${PRIVATE_KEY}`, (wf) => {
    push(wf).with!["app-client-id"] = expression(PRIVATE_KEY);
  }],
  ["the App key to another workflow", PIN, "may not take", (wf) => {
    pinSync(wf).uses = "attacker/repo/.github/workflows/x.yml@main";
  }],
  ["a push with no client id", BUMP, "must be given app-client-id", (wf) => {
    delete push(wf).with!["app-client-id"];
  }],
  ["a token with no key", CARGO, "must be given private-key", (wf) => {
    delete mint(wf).with!["private-key"];
  }],
  ["a sync with no key", PIN, `must be given ${PRIVATE_KEY}`, (wf) => {
    delete (pinSync(wf).secrets as Record<string, string>)[PRIVATE_KEY];
  }],
  ["a fallback on the App key", BUMP, "must be given app-private-key", (wf) => {
    push(wf).with!["app-private-key"] =
      `\${{ secrets.${PRIVATE_KEY} || secrets.GITHUB_TOKEN }}`;
  }],
  ["a push that may fall back", BUMP, "may fall back", (wf) => {
    push(wf).with!["allow-github-token"] = "true";
  }],
  ["a push silent about falling back", BUMP, "may fall back", (wf) => {
    delete push(wf).with!["allow-github-token"];
  }],
  ["another repository", DENO, "must name repositories", (wf) => {
    mint(wf).with!.repositories = "NEAT-AI,NEAT-AI-core";
  }],
  ["no repository named", DENO, "must name repositories", (wf) => {
    delete mint(wf).with!.repositories;
  }],
  ["an owner", DENO, "sets owner", (wf) => {
    mint(wf).with!.owner = "stSoftwareAU";
  }],
  ["a token left alive", DENO, "sets skip-token-revoke", (wf) => {
    mint(wf).with!["skip-token-revoke"] = true;
  }],
  ["an extra permission", CARGO, "permission-administration", (wf) => {
    mint(wf).with!["permission-administration"] = "write";
  }],
  ["no permissions listed", CARGO, "wrong permissions", (wf) => {
    delete mint(wf).with!["permission-contents"];
    delete mint(wf).with!["permission-pull-requests"];
  }],
  ["a fallback on the PR token", DENO, "not from an earlier", (wf) => {
    raise(wf).with!.token =
      "${{ steps.app-token.outputs.token || secrets.GITHUB_TOKEN }}";
  }],
  ["no PR token", DENO, "not from an earlier", (wf) => {
    delete raise(wf).with!.token;
  }],
  ["a token minted after its use", CARGO, "not from an earlier", (wf) => {
    const steps = opener(wf).steps!;
    steps.push(...steps.splice(steps.indexOf(mint(wf)), 1));
  }],
  ["a conditional push", BUMP, "has if", (wf) => {
    push(wf).if = "always()";
  }],
  ["a conditional token", DENO, "has if", (wf) => {
    mint(wf).if = "false";
  }],
  ["a conditional pull request", DENO, "has if", (wf) => {
    raise(wf).if = "false";
  }],
  ["a hidden push failure", BUMP, "has continue-on-error", (wf) => {
    push(wf)["continue-on-error"] = true;
  }],
  ["a hidden job failure", CARGO, "job has continue-on-error", (wf) => {
    opener(wf)["continue-on-error"] = true;
  }],
  ["a hidden push job failure", BUMP, "job has continue-on-error", (wf) => {
    wf.jobs!["update-version"]["continue-on-error"] = true;
  }],
  ["a push that waits for approval", BUMP, "job has environment", (wf) => {
    wf.jobs!["update-version"].environment = "release";
  }],
  ["a manual approval", CARGO, "job has environment", (wf) => {
    opener(wf).environment = "release";
  }],
  ["a write scope on the job", DENO, "holds a write scope", (wf) => {
    opener(wf).permissions = { contents: "write" };
  }],
  ["write-all on the job", DENO, "holds a write scope", (wf) => {
    opener(wf).permissions = "write-all";
  }],
  ["an inherited write scope", DENO, "holds a write scope", (wf) => {
    delete opener(wf).permissions;
    wf.permissions = { "pull-requests": "write" };
  }],
  ["default permissions", DENO, "holds a write scope", (wf) => {
    delete opener(wf).permissions;
    delete wf.permissions;
  }],
  ["a sync with no gate", PIN, "needs no job that mints", (wf) => {
    delete pinSync(wf).needs;
  }],
  ["a sync behind another job", PIN, "needs no job that mints", (wf) => {
    pinSync(wf).needs = ["check-pin"];
  }],
  ["a sync run past its gate", PIN, "deno-pin-sync job has if", (wf) => {
    pinSync(wf).if = "always()";
  }],
  ["a gate that cannot fail", PIN, "job has continue-on-error", (wf) => {
    gate(wf)["continue-on-error"] = true;
  }],
  ["a conditional gate token", PIN, "has if", (wf) => {
    gateMint(wf).if = "false";
  }],
  ["a hidden gate token failure", PIN, '" has continue-on-error', (wf) => {
    gateMint(wf)["continue-on-error"] = true;
  }],
  ["a gate that asks for too much", PIN, "wrong permissions", (wf) => {
    gateMint(wf).with!["permission-pull-requests"] = "write";
  }],
];

for (const [name, file, expected, change] of BREAKS) {
  Deno.test(`the credential rules reject ${name} (Issue #4679)`, () => {
    assertEquals(auditCredentials(WORKFLOWS[file]), []);
    const broken = structuredClone(WORKFLOWS[file]);
    change(broken);
    const problems = auditCredentials(broken);
    assert(
      problems.some((problem) => problem.includes(expected)),
      `expected "${expected}" in ${JSON.stringify(problems)}`,
    );
  });
}

Deno.test("the credential rules reach a composite action's steps (Issue #4679)", () => {
  const action = (fallBack: string): Workflow => ({
    runs: {
      steps: [{
        name: "Push",
        uses: `${BOT_PUSH}@main`,
        with: { "allow-github-token": fallBack },
      }],
    },
  });
  const fallsBack = 'runs step "Push" may fall back to GITHUB_TOKEN';
  assert(auditCredentials(action("true")).includes(fallsBack));
  assert(!auditCredentials(action("false")).includes(fallsBack));
});

const ALLOWED_CHANGES: [string, Change][] = [
  ["a script that only names a secret", (wf) => {
    wf.jobs!["update-version"].steps!.push({
      run: 'echo "secrets.ACTIONS_PUSH" # secrets.OTHER',
    });
  }],
  ["the Codecov token", setEnv(expression("CODECOV_TOKEN"))],
  ["a quoted mention in an expression", setEnv("${{ 'secrets.OTHER' }}")],
  ["an output called secrets", setEnv("${{ needs.a.outputs.secrets }}")],
];

for (const [name, change] of ALLOWED_CHANGES) {
  Deno.test(`the credential rules allow ${name} (Issue #4679)`, () => {
    const changed = structuredClone(WORKFLOWS[BUMP]);
    change(changed);
    assertEquals(auditCredentials(changed), []);
  });
}

const WEEKLY: [string, string[]][] = [
  [DENO, ["deno.json", "deno.lock"]],
  [CARGO, ["Cargo.lock"]],
];

/** `on:` as a map, whichever of GitHub's three forms it takes. */
function triggers(wf: Workflow): Record<string, unknown> {
  const on = wf.on;
  if (typeof on === "string") return { [on]: null };
  if (Array.isArray(on)) {
    return Object.fromEntries(on.map((name) => [name, null]));
  }
  return (on ?? {}) as Record<string, unknown>;
}

const TYPES = ["opened", "synchronize", "reopened", "ready_for_review"];
const NOT_DRAFT =
  "github.event_name != 'pull_request' || !github.event.pull_request.draft";

/**
 * When each writer starts, and the `if` of each of its jobs, as they were on
 * Develop before Issue #4679. New here: the pin sync's gate and `check-pin`, and
 * the weekly workflows' `open-pull-request` jobs.
 */
const STARTS: [string, unknown, Record<string, string | undefined>][] = [
  [BUMP, { pull_request: { types: TYPES, branches: ["Develop"] } }, {
    "update-version": NOT_DRAFT,
  }],
  ["quality.yml", {
    pull_request: { types: TYPES, branches: ["Develop", "milestone/*"] },
    workflow_dispatch: null,
  }, {
    "quality": NOT_DRAFT,
    "push-fixes":
      `(needs.quality.outputs.has_changes == 'true') && (${NOT_DRAFT})`,
  }],
  [PIN, { pull_request: { types: TYPES } }, {
    "push-credentials":
      "github.event.pull_request.head.repo.full_name == github.repository && !github.event.pull_request.draft && github.actor != 'dependabot[bot]'",
    "deno-pin-sync": undefined,
    "check-pin":
      "${{ !cancelled() && needs.push-credentials.result != 'success' && !github.event.pull_request.draft }}",
  }],
  [DENO, { schedule: [{ cron: "0 6 * * 1" }], workflow_dispatch: null }, {
    "outdated": undefined,
    "open-pull-request": undefined,
  }],
  [CARGO, { schedule: [{ cron: "0 6 * * 1" }], workflow_dispatch: null }, {
    "upgrade": undefined,
    "open-pull-request": undefined,
  }],
];

for (const [file, on, conditions] of STARTS) {
  Deno.test(`${file} starts by itself, and none of its jobs is switched off (Issue #4679)`, () => {
    const wf = WORKFLOWS[file];
    assertEquals(triggers(wf), on);
    assertEquals(
      Object.fromEntries(
        Object.entries(wf.jobs!).map(([id, job]) => [id, job.if]),
      ),
      conditions,
    );
  });
}

/** True when a job's `if` looks at who pushed. */
function skipsByPusher(condition: string): boolean {
  // The push App is a different actor from Dependabot, so this skips no push of ours.
  const rest = condition.replaceAll("github.actor != 'dependabot[bot]'", "");
  return /actor|sender|\[bot\]/.test(rest);
}

Deno.test("only the exact Dependabot condition may name who pushed (Issue #4679)", () => {
  const dependabot = "github.actor != 'dependabot[bot]'";
  assertEquals(skipsByPusher(`!github.event.draft && ${dependabot}`), false);
  for (
    const condition of [
      "github.actor != 'neat-push[bot]'",
      "!endsWith(github.actor, '[bot]')",
      "github.event.sender.type != 'Bot'",
      `${dependabot} && github.actor != 'neat-push[bot]'`,
    ]
  ) {
    assert(skipsByPusher(condition), `${condition} must be flagged`);
  }
});

Deno.test("the committed pin is still checked when the sync cannot run (Issue #4679)", () => {
  const job = WORKFLOWS[PIN].jobs!["check-pin"];
  assertEquals(job.needs, "push-credentials");
  assertEquals(allSecretsRead(job), []);
  assert(
    job.steps?.some((s) => s.run?.trim() === "./scripts/check-deno-pin.sh"),
    "check-pin must run the pin checker",
  );
});

/** What would keep a bot's push from starting a pull request workflow again. */
function restartProblems(wf: Workflow): string[] {
  const on = triggers(wf);
  if (!("pull_request" in on)) return [];
  const types = (on.pull_request as { types?: string[] } | null)?.types;
  const problems: string[] = [];
  if (types && !["opened", "synchronize"].every((t) => types.includes(t))) {
    problems.push(`types ${types}`);
  }
  for (const [id, job] of Object.entries(wf.jobs ?? {})) {
    if (skipsByPusher(job.if ?? "")) {
      problems.push(`job ${id} skips by who pushed`);
    }
  }
  return problems;
}

Deno.test("a bot's push starts the pull request's workflows again (Issue #4679)", () => {
  const offenders = Object.entries(WORKFLOWS).flatMap(([file, wf]) =>
    restartProblems(wf).map((problem) => `${file}: ${problem}`)
  );
  assertEquals(offenders, []);
});

Deno.test("a pull request workflow that ignores a bot's push is found (Issue #4679)", () => {
  const withTypes = (...types: string[]): Workflow => ({
    on: { pull_request: { types } },
  });
  assertEquals(restartProblems(withTypes("opened", "synchronize")), []);
  assertEquals(restartProblems(withTypes("opened")), ["types opened"]);
  assertEquals(
    restartProblems(withTypes("synchronize")),
    ["types synchronize"],
  );
  const jobs = { test: { if: "github.actor != 'neat-push[bot]'" } };
  const skips = ["job test skips by who pushed"];
  assertEquals(restartProblems({ on: "pull_request", jobs }), skips);
  assertEquals(restartProblems({ on: "schedule", jobs }), []);
});

/** The steps that run the repository's own code. */
const repositorySteps = (steps: Step[]) =>
  steps.filter((step) => stepRunsRepoCode(step) || step.uses?.startsWith("./"));

Deno.test("a step that runs repository code is found (Issue #4679)", () => {
  const script = { run: "./build.sh" };
  const action = { uses: "./.github/actions/setup-neat" };
  const harmless = { uses: "actions/checkout@main" };
  assertEquals(
    repositorySteps([script, action, harmless]),
    [script, action],
  );
});

Deno.test("the weekly updates run no repository code beside the App's key (Issue #4679)", () => {
  for (const [file] of WEEKLY) {
    const jobs = Object.values(WORKFLOWS[file].jobs!);
    const minting = jobs.filter(mintsToken);
    assertEquals(minting.length, 1, `${file} must mint one token`);
    assertEquals(
      repositorySteps(minting[0].steps!),
      [],
      `${file} runs repository code beside the App's key`,
    );
    const updating = jobs.filter((job) =>
      job.steps?.some((step) => step.name === "Make the patch")
    );
    assertEquals(updating.length, 1, `${file} must make one patch`);
    assertEquals(allSecretsRead(updating[0]), []);
  }
});

function scriptOf(file: string, name: string): string {
  const step = Object.values(WORKFLOWS[file].jobs!)
    .flatMap((job) => job.steps ?? []).find((s) => s.name === name);
  assert(step?.run, `${file} has no "${name}" script`);
  return step.run;
}

const GIT_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

async function run(
  cwd: string,
  command: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  const { code, stdout, stderr } = await new Deno.Command(command, {
    args,
    cwd,
    // A GIT_DIR from a git hook would send these commits to the real repository.
    clearEnv: true,
    env: { PATH: Deno.env.get("PATH") ?? "", ...GIT_ENV, ...env },
    stdin: "null",
  }).output();
  const decoder = new TextDecoder();
  return { code, output: decoder.decode(stdout) + decoder.decode(stderr) };
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { code, output } = await run(cwd, "git", [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    ...args,
  ]);
  assertEquals(code, 0, output);
  return output;
}

const OTHER = "mod.ts";
const AFTER = "after\r\nno newline at the end";

/** The two jobs' checkouts of one commit, and a runner temp for each. */
async function withCheckouts(
  files: string[],
  body: (checkouts: {
    update: string;
    open: string;
    made: string;
    handed: string;
  }) => Promise<void>,
): Promise<void> {
  const root = await Deno.makeTempDir({ prefix: "patch-hand-over-" });
  const update = join(root, "update");
  const open = join(root, "open");
  const made = join(root, "made");
  const handed = join(root, "handed");
  try {
    await Promise.all(
      [update, made, join(handed, "dependency-update")].map((dir) =>
        Deno.mkdir(dir, { recursive: true })
      ),
    );
    await git(update, "init", "--quiet");
    await Promise.all(
      [...files, OTHER].map((file) =>
        Deno.writeTextFile(join(update, file), "before\n")
      ),
    );
    await git(update, "add", "--all");
    await git(update, "commit", "--quiet", "--message", "before");
    await git(root, "clone", "--quiet", update, open);
    await body({ update, open, made, handed });
  } finally {
    await Deno.remove(root, { recursive: true });
  }
}

const bash = (cwd: string, script: string, temp: string) =>
  run(cwd, "bash", ["-c", script], { RUNNER_TEMP: temp });

for (const [file, deps] of WEEKLY) {
  const make = () => scriptOf(file, "Make the patch");
  const apply = () => scriptOf(file, "Apply the patch");

  const change = (dir: string, names: string[]) =>
    Promise.all(
      names.map((name) => Deno.writeTextFile(join(dir, name), AFTER)),
    );
  const patchIn = (temp: string) =>
    join(temp, "dependency-update", "change.patch");
  const changed = async (dir: string) =>
    (await git(dir, "status", "--porcelain")).split("\n").filter(Boolean)
      .map((line) => line.slice(3)).sort();

  Deno.test(`${file} hands the dependency files over byte for byte (Issue #4679)`, async () => {
    await withCheckouts(deps, async ({ update, open, made, handed }) => {
      await change(update, deps);
      assertEquals((await bash(update, make(), made)).code, 0);
      await Deno.copyFile(join(made, "change.patch"), patchIn(handed));
      const result = await bash(open, apply(), handed);
      assertEquals(result.code, 0, result.output);
      assertEquals(await changed(open), [...deps].sort());
      const landed = await Promise.all(
        deps.map((name) => Deno.readTextFile(join(open, name))),
      );
      assertEquals(landed, deps.map(() => AFTER));
    });
  });

  Deno.test(`${file} passes with nothing to update (Issue #4679)`, async () => {
    await withCheckouts(deps, async ({ update, open, made, handed }) => {
      assertEquals((await bash(update, make(), made)).code, 0);
      await Deno.copyFile(join(made, "change.patch"), patchIn(handed));
      const result = await bash(open, apply(), handed);
      assertEquals(result.code, 0, result.output);
      assertEquals(await changed(open), []);
    });
  });

  /** A patch the update job tampered with, applied by the second job. */
  const applyTampered = (
    names: string[],
    check: (code: number, output: string, files: string[]) => void,
  ) =>
    withCheckouts(deps, async ({ update, open, handed }) => {
      await change(update, names);
      await git(update, "diff", "--binary", `--output=${patchIn(handed)}`);
      const result = await bash(open, apply(), handed);
      check(result.code, result.output, await changed(open));
    });

  Deno.test(`${file} lands only the dependency files of a patch (Issue #4679)`, async () => {
    await applyTampered([...deps, OTHER], (code, output, files) => {
      assertEquals(code, 0, output);
      assertEquals(files, [...deps].sort());
    });
  });

  Deno.test(`${file} fails a patch with no dependency file (Issue #4679)`, async () => {
    await applyTampered([OTHER], (code, output, files) => {
      assertEquals(code, 1, output);
      assert(output.includes("changes no dependency file"), output);
      assertEquals(files, []);
    });
  });

  Deno.test(`${file} fails when no patch arrives (Issue #4679)`, async () => {
    await withCheckouts(deps, async ({ open, handed }) => {
      const result = await bash(open, apply(), handed);
      assertEquals(result.code, 1, result.output);
      assert(result.output.includes("handed over no patch"), result.output);
    });
  });
}
