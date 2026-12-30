import { assertEquals, assertRejects } from "@std/assert";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DiscoveryError } from "@errors/DiscoveryError.ts";
import { DiscoveryReplayRunner } from "@discovery/DiscoveryReplayRunner.ts";
import { makeBaseCreature } from "../fixtures/SimpleCreatures.ts";

Deno.test({
  name: "discoveryDir says so when the library cannot be used",
  // The process remembers the answer, so no other test here may need it.
  permissions: { read: true, write: true, env: true, sys: true, ffi: false },
  fn: async () => {
    const error = await assertRejects(
      () => makeBaseCreature().discoveryDir("/tmp/data", {}),
      DiscoveryError,
      "Discovery requires NEAT-AI's Rust library",
    );
    assertEquals(error.reason, "LIBRARY_NOT_FOUND");
  },
});

Deno.test("DiscoveryReplayRunner throws ConfigurationError when discoverySuccessCacheDir is not set", async () => {
  const runner = new DiscoveryReplayRunner();
  const creature = makeBaseCreature();

  await assertRejects(
    () =>
      runner.replayDir({
        creature,
        dataDir: "/tmp/data",
        options: {},
      }),
    ConfigurationError,
    "discoverySuccessCacheDir",
  );
});
