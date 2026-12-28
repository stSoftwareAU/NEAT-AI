import { assert, assertEquals } from "@std/assert";
import { expandGlobSync } from "@std/fs";
import { toFileUrl } from "@std/path";

/** The text of every recorded file, by path. */
function recorded(): Record<string, string> {
  return Object.fromEntries(
    [...expandGlobSync("test/fixtures/{breed,evolution}/**/*.json")]
      .map(({ path }) => [path, Deno.readTextFileSync(path)]),
  );
}

// The test shards load every file under `test/`. A recorder that wrote then
// would replace the answers that its replay test is there to check.
Deno.test("a recorder writes nothing when it is only loaded", async () => {
  const recorders = [...expandGlobSync("test/fixtures/**/record.ts")];
  assert(recorders.length > 0);
  const before = recorded();
  await Promise.all(recorders.map(({ path }) => import(toFileUrl(path).href)));
  assertEquals(recorded(), before);
});
