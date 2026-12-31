import { assertRejects } from "@std/assert";
import { ConfigurationError } from "@errors/ConfigurationError.ts";
import { DiscoveryReplayRunner } from "@discovery/DiscoveryReplayRunner.ts";
import { makeBaseCreature } from "../fixtures/SimpleCreatures.ts";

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
