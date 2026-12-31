/**
 * `settings` for a library that reads JSON: `{"$js": "NaN"}` and the like stand
 * for what JSON has no word for, so that Rust can refuse them by name.
 */
export function toPlain(settings: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).map(([name, value]) => [name, plain(value)]),
  );
}

/** One value, as {@link toPlain} has it. */
export function plain(value: unknown): unknown {
  switch (typeof value) {
    case "boolean":
    case "string":
      return value;
    case "number":
      if (Object.is(value, -0)) return { $js: "-0" };
      return Number.isFinite(value) ? value : { $js: String(value) };
    case "object":
      if (value === null) return null;
      return Array.isArray(value) ? Array.from(value, plain) : toPlain(value);
    default:
      return { $js: typeof value };
  }
}
