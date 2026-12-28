import {
  DEFAULT_BIAS_REGULARISATION_CONFIG,
  type RequiredBiasRegularisationConfig,
} from "@config/BiasRegularisationConfig.ts";
import type { Creature } from "@creature";
import { CoreMutationOperator } from "@mutate/CoreMutationOperator.ts";
import { coreBiasRegularisation } from "@mutate/CoreOptions.ts";

/** Changes the bias of a neuron. */
export class ModBias extends CoreMutationOperator {
  protected readonly operator = "MOD_BIAS";

  constructor(
    creature: Creature,
    private readonly config: RequiredBiasRegularisationConfig =
      DEFAULT_BIAS_REGULARISATION_CONFIG,
  ) {
    super(creature);
  }

  protected override options() {
    return { biasRegularisation: coreBiasRegularisation(this.config) };
  }
}
