/**
 * Dependabot raises the updates of this repository's GitHub Actions, and the
 * security updates of its crates (Issues #3007 and #3667). GitHub checks the
 * schema of `.github/dependabot.yml`; these tests hold it to the policy:
 *
 * - every directory that pins an action is read;
 * - every external release waits at least seven days, the floor of Semgrep's
 *   `dependabot-missing-cooldown` rule. Dependabot never applies the wait to a
 *   security update;
 * - only stSoftwareAU's own actions skip the wait, because a new release is how
 *   a fix reaches this repository;
 * - nothing is ignored, because that would stop its security updates too;
 * - crates and Deno packages are left to `cargo-upgrade.yml` and
 *   `deno-outdated.yml`, which two movers would race.
 *
 * `WorkflowActionPinning.ts` holds the pins to the form Dependabot can move.
 */

import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";

const CONFIG = new URL("../../.github/dependabot.yml", import.meta.url);
const MINIMUM_DAYS = 7;
const OWN_ACTIONS = "stSoftwareAU/*";

interface Update {
  "package-ecosystem": string;
  directory?: string;
  directories?: string[];
  "open-pull-requests-limit"?: number;
  cooldown?: {
    exclude?: string[];
    include?: string[];
    [days: string]: unknown;
  };
  allow?: unknown;
  ignore?: unknown;
}
interface Config {
  version: number;
  updates: Update[];
}

async function readConfig(): Promise<Config> {
  return parse(await Deno.readTextFile(CONFIG)) as Config;
}

/** Every way `config` breaks the policy; empty when it keeps it. */
function auditPolicy(config: Config): string[] {
  const problems: string[] = [];
  const entry = (ecosystem: string) =>
    config.updates.find((u) => u["package-ecosystem"] === ecosystem);

  const actions = entry("github-actions");
  for (const directory of ["/", "/.github/actions/*"]) {
    if (!actions?.directories?.includes(directory)) {
      problems.push(`no github-actions entry reads ${directory}`);
    }
  }
  if (actions?.["open-pull-requests-limit"] === 0) {
    problems.push("github-actions version updates are switched off");
  }
  if (!actions?.cooldown?.exclude?.includes(OWN_ACTIONS)) {
    problems.push("our own actions are held back");
  }
  if (entry("cargo")?.["open-pull-requests-limit"] !== 0) {
    problems.push("cargo must be registered for security updates only");
  }
  if (entry("deno")) problems.push("deno would race deno-outdated.yml");

  for (const update of config.updates) {
    const name = update["package-ecosystem"];
    const { exclude = [], include, ...waits } = update.cooldown ?? {};
    if (!("default-days" in waits)) problems.push(`${name} has no wait`);
    for (const [key, days] of Object.entries(waits)) {
      if (!(typeof days === "number" && days >= MINIMUM_DAYS)) {
        problems.push(`${name} waits ${days} days (${key})`);
      }
    }
    if (include) problems.push(`${name} holds only what it includes`);
    for (const dependency of exclude) {
      if (!dependency.startsWith("stSoftwareAU/")) {
        problems.push(`${name} lets external ${dependency} skip the wait`);
      }
    }
    for (const key of ["allow", "ignore"] as const) {
      if (update[key]) problems.push(`${name} sets ${key}`);
    }
  }
  return problems;
}

Deno.test("dependabot.yml keeps the update policy (Issue #3667)", async () => {
  const config = await readConfig();
  assertEquals(config.version, 2);
  assertEquals(auditPolicy(config), []);
});

const BREAKS: [string, string, (cargo: Update, actions: Update) => void][] = [
  ["a missing wait", "github-actions has no wait", (_, actions) => {
    actions.cooldown = { exclude: [OWN_ACTIONS] };
  }],
  ["a wait under seven days", "cargo waits 6 days", (cargo) => {
    cargo.cooldown!["default-days"] = 6;
  }],
  ["a wait that is not a number", "cargo waits soon days", (cargo) => {
    cargo.cooldown!["default-days"] = "soon";
  }],
  ["a shorter wait for patches", "semver-patch-days", (_, actions) => {
    actions.cooldown!["semver-patch-days"] = 1;
  }],
  ["a wait for some packages only", "holds only", (_, actions) => {
    actions.cooldown!.include = ["actions/checkout"];
  }],
  ["an external action exempt from the wait", "attacker/*", (_, actions) => {
    actions.cooldown!.exclude!.push("attacker/*");
  }],
  ["our own actions held back", "our own actions", (_, actions) => {
    actions.cooldown!.exclude = [];
  }],
  ["an allow list", "sets allow", (_, actions) => {
    actions.allow = [{ "dependency-name": "stSoftwareAU/*" }];
  }],
  ["an ignored action", "sets ignore", (_, actions) => {
    actions.ignore = [{ "dependency-name": "actions/checkout" }];
  }],
  ["a directory no longer read", "/.github/actions/*", (_, actions) => {
    actions.directories = ["/"];
  }],
  ["action updates switched off", "switched off", (_, actions) => {
    actions["open-pull-requests-limit"] = 0;
  }],
  ["a second mover for crates", "security updates only", (cargo) => {
    delete cargo["open-pull-requests-limit"];
  }],
  ["a second mover for Deno packages", "race deno-outdated.yml", (cargo) => {
    cargo["package-ecosystem"] = "deno";
  }],
];

for (const [name, expected, breakPolicy] of BREAKS) {
  Deno.test(`the dependabot.yml policy rejects ${name}`, async () => {
    const config = await readConfig();
    const [cargo, actions] = ["cargo", "github-actions"].map((ecosystem) =>
      config.updates.find((u) => u["package-ecosystem"] === ecosystem)!
    );
    breakPolicy(cargo, actions);
    const problems = auditPolicy(config);
    assert(
      problems.some((problem) => problem.includes(expected)),
      `expected "${expected}" in ${JSON.stringify(problems)}`,
    );
  });
}
