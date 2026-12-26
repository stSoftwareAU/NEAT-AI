import { assertEquals, assertThrows } from "@std/assert";
import "@wasm/WasmAutoInit.ts";
import { WasmError } from "@errors/WasmError.ts";
import { coreCompactVariants } from "@wasm/WasmCompactCreature.ts";

const cases = JSON.parse(
  Deno.readTextFileSync(
    new URL(
      "../fixtures/compact-core/compact_wasm_parity.json",
      import.meta.url,
    ),
  ),
);
const safe = cases.find((c: { name: string }) =>
  c.name === "safe/complement_bypass"
);
const aggressive = cases.find((c: { name: string }) =>
  c.name === "aggressive/complement_bypass"
);

Deno.test("core variants uses one request and decodes both canonical candidates", () => {
  let calls = 0;
  const request = { ...safe.request, mode: "variants" as const };
  const result = coreCompactVariants(request, (text: string) => {
    calls++;
    assertEquals(JSON.parse(text), request);
    return JSON.stringify({
      ok: true,
      safe: safe.response,
      aggressive: aggressive.response,
    });
  }, null);
  assertEquals(calls, 1);
  assertEquals(result.ok, true);
  if (!result.ok) throw new Error("Expected variants");
  assertEquals(result.safe.creature, safe.response.creature);
  assertEquals(result.aggressive.ok, true);
  if (result.aggressive.ok) {
    assertEquals(result.aggressive.creature, aggressive.response.creature);
  }
});

Deno.test("core variants keeps an aggressive refusal separate from the safe floor", () => {
  const result = coreCompactVariants(
    { ...safe.request, mode: "variants" },
    () =>
      JSON.stringify({
        ok: true,
        safe: safe.response,
        aggressive: {
          ok: false,
          failure: {
            malformed: false,
            reason: "DECLINED",
            message: "no usable aggressive candidate",
          },
        },
      }),
    null,
  );
  assertEquals(result.ok, true);
  if (!result.ok) throw new Error("Expected variants");
  assertEquals(result.safe.outcome, "changed");
  assertEquals(result.aggressive, {
    ok: false,
    reason: "DECLINED",
    message: "no usable aggressive candidate",
  });
});

Deno.test("core variants fails loud for absent bundle and incomplete pair", () => {
  assertThrows(
    () =>
      coreCompactVariants({ ...safe.request, mode: "variants" }, null, null),
    WasmError,
  );
  assertThrows(
    () =>
      coreCompactVariants(
        { ...safe.request, mode: "variants" },
        () => JSON.stringify({ ok: true, safe: safe.response }),
        null,
      ),
    WasmError,
  );
});

Deno.test("live core variants matches the standalone canonical candidates", () => {
  const result = coreCompactVariants({ ...safe.request, mode: "variants" });
  assertEquals(result.ok, true);
  if (!result.ok) throw new Error("Expected variants");
  assertEquals(result.safe.creature, safe.response.creature);
  assertEquals(result.aggressive.ok, true);
  if (result.aggressive.ok) {
    assertEquals(result.aggressive.creature, aggressive.response.creature);
  }
});

for (
  const recorded of cases.filter((
    c: { request: { mode: string; omitNoOpCreature?: boolean } },
  ) =>
    // Core's opt-in omitNoOpCreature (core Issue #1065) answers a noOp with no
    // creature, which no NEAT-AI caller asks for.
    c.request.mode === "variants" && c.request.omitNoOpCreature !== true
  )
) {
  Deno.test(`core variants replays ${recorded.name} as core answered it`, () => {
    const result = coreCompactVariants(
      recorded.request,
      () => JSON.stringify(recorded.response),
      null,
    );
    assertEquals(result.ok, recorded.response.ok);
    if (result.ok) {
      assertEquals(
        JSON.parse(JSON.stringify(result.safe)),
        recorded.response.safe,
      );
      if (result.aggressive.ok) {
        assertEquals(
          JSON.parse(JSON.stringify(result.aggressive)),
          recorded.response.aggressive,
        );
      } else {
        assertEquals(
          result.aggressive.reason,
          recorded.response.aggressive.failure.reason,
        );
        assertEquals(
          result.aggressive.message,
          recorded.response.aggressive.failure.message,
        );
      }
    } else {
      assertEquals(result.reason, recorded.response.failure.reason);
      assertEquals(result.message, recorded.response.failure.message);
    }
  });
}
