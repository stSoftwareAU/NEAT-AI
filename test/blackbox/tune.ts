import type { Creature } from "@creature";
import { fineTuneBeside, type TuningOptions } from "@blackbox/FineTune.ts";
import type { EvolutionWork } from "@neat/EvolutionWork.ts";

/** Up to `count` candidates from tuning `fittest` beside `previous`. */
export async function tune(
  fittest: Creature,
  previous: Creature,
  count = 10,
  { backtrack, work, ...options }: Partial<TuningOptions> & {
    backtrack?: boolean;
    work?: EvolutionWork;
  } = {},
): Promise<Creature[]> {
  const { found } = await fineTuneBeside(
    fittest,
    previous,
    [{ count, backtrack }],
    { feedbackLoop: false, ...options },
    work,
  );
  return found[0];
}
