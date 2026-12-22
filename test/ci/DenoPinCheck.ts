/**
 * The family Deno pin check runs in CI (NEAT-AI-core#1059).
 *
 * `scripts/check-deno-pin.sh` is a byte-for-byte copy of NEAT-AI-core's
 * canonical checker. It enforces that every `denoland/setup-deno` step, in a
 * workflow or a local composite action, reads `.deno-version`, that
 * `.deno-version` pins one exact 2.9.x release, and that each job checks the
 * repository out before installing Deno. Running it from a test keeps those
 * rules enforced in CI by the one shared checker, in place of the removed
 * local copy of the rules (`test/ci/DenoVersionPin.ts`).
 */

import { assertEquals, assertMatch } from "@std/assert";
import { fromFileUrl } from "@std/path";

const CHECKER = fromFileUrl(
  new URL("../../scripts/check-deno-pin.sh", import.meta.url),
);
const REPO_ROOT = fromFileUrl(new URL("../../", import.meta.url));

Deno.test("scripts/check-deno-pin.sh passes on this repository (NEAT-AI-core#1059)", async () => {
  const { code, stdout, stderr } = await new Deno.Command("bash", {
    args: [CHECKER, "--root", REPO_ROOT],
  }).output();
  const decoder = new TextDecoder();
  const out = decoder.decode(stdout);
  const err = decoder.decode(stderr);
  assertEquals(
    code,
    0,
    `check-deno-pin.sh failed (exit ${code}):\n${out}${err}`,
  );
  assertMatch(
    out,
    /^steps=[1-9]\d*$/m,
    `expected at least one setup-deno step, got:\n${out}`,
  );
});
