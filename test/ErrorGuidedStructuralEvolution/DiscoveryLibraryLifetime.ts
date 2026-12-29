import { assertEquals, assertRejects } from "@std/assert";
import { DiscoveryLibraryLifetime } from "@architecture/ErrorGuidedStructuralEvolution/DiscoveryLibraryLifetime.ts";

Deno.test("a requested library close waits for all that use it, including failures", async () => {
  let closed = 0;
  const lifetime = new DiscoveryLibraryLifetime(() => closed++);
  const succeeds = Promise.withResolvers<void>();
  const fails = Promise.withResolvers<void>();
  const first = lifetime.run(() => succeeds.promise);
  const second = lifetime.run(() => fails.promise);

  lifetime.close();
  succeeds.resolve();
  await first;
  assertEquals(closed, 0);

  fails.reject(new Error("it failed"));
  await assertRejects(() => second, Error, "it failed");
  assertEquals(closed, 1);
});
