/** Let the generation deadline timer and teardown run before more synchronous work. */
export async function generationCheckpoint(
  abandoned: () => boolean,
): Promise<boolean> {
  if (abandoned()) return false;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return !abandoned();
}
