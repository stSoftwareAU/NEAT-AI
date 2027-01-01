/**
 * Issue #2741 — the weekly `.github/workflows/deno-outdated.yml` workflow is
 * the only automated dep-bump path on the repo (the inline quality.yml step
 * was removed by Issue #2697). It must respect the documented dep-bump
 * quarantine: external Deno/JSR/npm versions younger than 24h must not be
 * picked up, so a freshly published malicious release cannot land in the
 * auto-raised PR.
 *
 * The window is deno.json's `minimumDependencyAge`, which `deno outdated`
 * reads by itself and which exempts @stsoftware/* (Issue #3667). The `--minimum-dependency-age` flag replaces that policy,
 * exemption included, so our own fixes would wait too
 * (NEAT-AI-Backpropagation#261). These tests hold the policy and fail if the
 * workflow passes the flag.
 */

import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));
const DENO_OUTDATED_WORKFLOW = join(
  REPO_ROOT,
  ".github/workflows/deno-outdated.yml",
);

Deno.test(
  "deno-outdated.yml leaves the quarantine to deno.json (Issue #2741, NEAT-AI-Backpropagation#261)",
  async () => {
    const fullBody = await Deno.readTextFile(DENO_OUTDATED_WORKFLOW);
    // Only executable `run:` steps matter; comments describe the flag in prose.
    const runs = fullBody.match(/^\s*run: deno\s+outdated.*$/gm) ?? [];
    assert(
      runs.length > 0,
      "deno-outdated.yml must still run `deno outdated --update --latest` — " +
        "it is the reviewable single source of truth for dep bumps.",
    );
    for (const run of runs) {
      assertEquals(
        run.trim(),
        "run: deno outdated --update --latest",
        "a --minimum-dependency-age flag replaces deno.json's policy, 0 lifting " +
          "the external quarantine and any other value holding @stsoftware/* back",
      );
    }
  },
);

Deno.test(
  "deno.json declares the native minimumDependencyAge window (Issue #3667)",
  async () => {
    const { minimumDependencyAge: window } = JSON.parse(
      await Deno.readTextFile(join(REPO_ROOT, "deno.json")),
    ) as { minimumDependencyAge?: { age?: string; exclude?: string[] } };
    assertEquals(
      window?.age,
      "P1D",
      'minimumDependencyAge.age must be the ISO-8601 one-day window "P1D", so ' +
        "a bare `deno outdated --update` inherits the quarantine — " +
        '"24 hours" is rejected by `deno check`',
    );
    for (const expected of ["jsr:@stsoftware/*", "npm:@stsoftware/*"]) {
      assert(
        window?.exclude?.includes(expected),
        `minimumDependencyAge.exclude must contain "${expected}" so internal ` +
          "stSoftwareAU deps update immediately (0h quarantine)",
      );
    }
  },
);
