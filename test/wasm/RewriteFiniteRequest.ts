/** Non-finite diagnostics follow the JSON wire path, including nested siblings. */
import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { WasmRequestError } from "@errors/WasmRequestError.ts";
import { callRewrite } from "@wasm/WasmPruneShared.ts";

function echoRequest(request: unknown) {
  return callRewrite(
    "test_rewrite",
    "request",
    (text) =>
      JSON.stringify({
        ok: true,
        echo: JSON.parse(text),
      }),
    null,
    () => request,
    (response) => response,
  );
}

for (
  const { request, path } of [
    { request: NaN, path: "$" },
    {
      request: { "a.b": [{ value: 1 }, { value: Infinity }] },
      path: '$["a.b"][1].value',
    },
    {
      request: { first: { nested: [{}] }, second: [{ value: -Infinity }] },
      path: "$.second[0].value",
    },
    { request: { first: [{}], second: { "": NaN } }, path: '$.second[""]' },
    {
      request: { wrapped: { toJSON: () => ({ value: Infinity }) } },
      path: "$.wrapped.value",
    },
  ]
) {
  Deno.test(`rewrite transport reports nonfinite number at ${path}`, () => {
    const error = assertThrows(() => echoRequest(request), WasmRequestError);
    assertEquals(error.reason, "INVALID_REQUEST");
    assertStringIncludes(error.message, `at ${path}:`);
  });
}

Deno.test("rewrite transport preserves ordinary JSON serialization", () => {
  const shared = { value: 42, absent: undefined };
  const request = {
    first: [shared, null],
    second: shared,
    wrapped: { toJSON: () => ({ value: -0.25 }) },
  };
  const response = echoRequest(request);
  assertEquals(response, {
    ok: true,
    echo: JSON.parse(JSON.stringify(request)),
  });
});
