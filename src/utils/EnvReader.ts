/** Reads environment variables: `Deno.env`, or what a test gives instead. */
export interface EnvReader {
  get(key: string): string | undefined;
}
