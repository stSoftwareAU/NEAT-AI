import {
  DEFAULT_WEIGHT_REGULARISATION_CONFIG,
  type RequiredWeightRegularisationConfig,
} from "@config/WeightRegularisationConfig.ts";
import type { Creature } from "@creature";
import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";
import { coreWeightRegularisation } from "@mutate/CoreOptions.ts";

/** Changes the weight of a connection. */
export class ModWeight extends CoreMutationOperator {
  protected readonly operator = "MOD_WEIGHT";

  constructor(
    creature: Creature,
    private readonly config: RequiredWeightRegularisationConfig =
      DEFAULT_WEIGHT_REGULARISATION_CONFIG,
  ) {
    super(creature);
  }

  protected override options() {
    return { weightRegularisation: coreWeightRegularisation(this.config) };
  }
}
