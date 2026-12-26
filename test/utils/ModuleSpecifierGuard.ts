import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { ValidationError } from "@errors/ValidationError.ts";
import { assertLocalModuleSpecifier } from "@utils/ModuleSpecifierGuard.ts";

Deno.test("ModuleSpecifierGuard accepts relative specifiers", () => {
  assertLocalModuleSpecifier("./MyAdapter.ts", "adapter");
  assertLocalModuleSpecifier("../costs/MyCost.ts", "cost");
  assertLocalModuleSpecifier(".test/costs/customCost/cost.ts", "cost");
});

Deno.test("ModuleSpecifierGuard accepts absolute filesystem paths", () => {
  assertLocalModuleSpecifier("/tmp/adapters/MyAdapter.ts", "adapter");
  assertLocalModuleSpecifier("C:\\adapters\\MyAdapter.ts", "adapter");
});

Deno.test("ModuleSpecifierGuard accepts file: URLs", () => {
  assertLocalModuleSpecifier("file:///tmp/adapters/MyAdapter.ts", "adapter");
  assertLocalModuleSpecifier("FILE:///tmp/adapters/MyAdapter.ts", "adapter");
});

Deno.test("ModuleSpecifierGuard rejects remote schemes", () => {
  for (
    const specifier of [
      "https://evil.example/adapter.ts",
      "http://evil.example/adapter.ts",
      "data:text/javascript,export default class {}",
      "blob:https://evil.example/1234",
      "jsr:@evil/adapter",
      "npm:evil-adapter",
    ]
  ) {
    const error = assertThrows(
      () => assertLocalModuleSpecifier(specifier, "adapter"),
      ValidationError,
    );
    assertStringIncludes(error.message, "adapter");
  }
});

Deno.test("ModuleSpecifierGuard names the rejected scheme in the error", () => {
  const error = assertThrows(
    () => assertLocalModuleSpecifier("https://evil.example/a.ts", "adapter"),
    ValidationError,
  );
  assertStringIncludes(error.message, "https:");
});

Deno.test("ModuleSpecifierGuard rejects empty and blank specifiers", () => {
  for (const specifier of ["", "   "]) {
    assertThrows(
      () => assertLocalModuleSpecifier(specifier, "adapter"),
      ValidationError,
    );
  }
});

Deno.test("ModuleSpecifierGuard rejects non-string specifiers", () => {
  assertThrows(
    () =>
      assertLocalModuleSpecifier(
        undefined as unknown as string,
        "adapter",
      ),
    ValidationError,
  );
});

Deno.test("ModuleSpecifierGuard rejects a scheme hidden by surrounding whitespace", () => {
  assertThrows(
    () => assertLocalModuleSpecifier("  https://evil.example/a.ts ", "adapter"),
    ValidationError,
  );
});

Deno.test("ModuleSpecifierGuard error is a ValidationError with OTHER reason", () => {
  const error = assertThrows(
    () => assertLocalModuleSpecifier("https://evil.example/a.ts", "adapter"),
    ValidationError,
  );
  assert(error.reason === "OTHER");
});

Deno.test("ModuleSpecifierGuard rejects ASCII controls before trimming", () => {
  const codes = [...Array.from({ length: 32 }, (_, code) => code), 127];
  for (const code of codes) {
    const control = String.fromCharCode(code);
    for (
      const specifier of [
        `${control}./MyAdapter.ts`,
        `./MyAdapter.ts${control}`,
        `./My${control}Adapter.ts`,
        `da${control}ta:text/javascript,export default class {}`,
        `ht${control}tps://evil.example/a.ts`,
        control,
      ]
    ) {
      const error = assertThrows(
        () => assertLocalModuleSpecifier(specifier, "adapter"),
        ValidationError,
      );
      assertEquals(error.reason, "OTHER");
      assertEquals(
        error.message,
        "adapter: module specifier must not contain ASCII control characters.",
      );
    }
  }
});

Deno.test("ModuleSpecifierGuard rejects paired leading separators", () => {
  for (const prefix of ["//", "/\\", "\\/", "\\\\"]) {
    for (
      const specifier of [
        `${prefix}evil.example/a.ts`,
        `  ${prefix}evil.example/a.ts  `,
        `\u00a0${prefix}evil.example/a.ts\u00a0`,
      ]
    ) {
      const error = assertThrows(
        () => assertLocalModuleSpecifier(specifier, "adapter"),
        ValidationError,
      );
      assertEquals(error.reason, "OTHER");
      assertEquals(
        error.message,
        "adapter: module specifier must not begin with paired slashes or backslashes.",
      );
    }
  }
});

Deno.test("ModuleSpecifierGuard accepts local specifiers with surrounding spaces", () => {
  for (
    const specifier of [
      "./MyAdapter.ts",
      "../MyAdapter.ts",
      "/tmp/MyAdapter.ts",
      "C:\\adapters\\MyAdapter.ts",
      "file:///tmp/MyAdapter.ts",
    ]
  ) {
    assertLocalModuleSpecifier(`  ${specifier}  `, "adapter");
  }
});
