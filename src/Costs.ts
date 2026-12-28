/*******************************************************************************
 **                                  COST FUNCTIONS
 ** https://en.wikipedia.org/wiki/Loss_function
 *******************************************************************************/

import type { CostInterface } from "@costs/CostInterface.ts";
import { ValidationError } from "@errors/ValidationError.ts";
import {
  BUILT_IN_COST_NAMES,
  BuiltInCost,
  type BuiltInCostName,
} from "@costs/BuiltInCost.ts";

export { BUILT_IN_COST_NAMES, type BuiltInCostName };

/**
 * Cost name used throughout configuration.
 *
 * This is intentionally restricted to built-in costs so configuration surfaces
 * (eg. `NeatOptions.costName`) only offer known values like "MSE" and "MAE".
 *
 * A cost registered with `Costs.registerCustomCost()` is found by name through
 * `Costs.find()`; it cannot be named in the configuration.
 */
export type CostName = BuiltInCostName;

/**
 * Factory class for creating cost function instances.
 * Provides access to various loss functions used in neural network training.
 */
export class Costs {
  /** Registry of all cost functions (predefined + custom) */
  private static costRegistry = new Map<string, () => CostInterface>();

  /** Registry of custom cost functions */
  private static customCosts = new Map<string, CostInterface>();

  /**
   * Initialize the static cost registry with predefined cost functions
   */
  private static initializeRegistry(): void {
    if (this.costRegistry.size > 0) {
      return; // Already initialized
    }

    for (const name of BUILT_IN_COST_NAMES) {
      this.costRegistry.set(name, () => new BuiltInCost(name));
    }
  }

  /**
   * Helper method to register a cost function from an instance.
   * Creates a factory function that returns a new instance each time.
   *
   * @param cost - The cost function instance to register
   */
  private static registerFromInstance(cost: CostInterface): void {
    const costClass = cost.constructor as new () => CostInterface;
    this.costRegistry.set(cost.getName(), () => new costClass());
  }

  /**
   * Registers a cost function using its getName() method as the key.
   * Creates a factory function that returns a new instance each time.
   *
   * @param cost - The cost function instance to register
   */
  static register(cost: CostInterface): void {
    this.initializeRegistry();
    this.registerFromInstance(cost);
  }

  /**
   * Registers a custom cost function that can be used by name.
   *
   * @param costFunction - The cost function instance to register
   */
  static registerCustomCost(costFunction: CostInterface): void {
    this.customCosts.set(costFunction.getName(), costFunction);
  }

  /**
   * Registers a cost function factory that creates instances on demand.
   * This is useful for cost functions that need to be instantiated fresh each time.
   *
   * @param name - The name to register the cost function under
   * @param factory - A function that creates a new cost function instance
   */
  static registerCostFactory(name: string, factory: () => CostInterface): void {
    this.initializeRegistry();
    this.costRegistry.set(name, factory);
  }

  /**
   * Finds and returns a cost function instance by name.
   *
   * @param name - The name of the cost function to retrieve
   * @returns A cost function instance implementing CostInterface
   * @throws {Error} When an unknown cost function name is provided
   */
  static find(name: string): CostInterface {
    this.initializeRegistry();

    // Check custom cost functions first (these are pre-instantiated)
    const customCost = this.customCosts.get(name);
    if (customCost) {
      return customCost;
    }

    // Check predefined cost functions
    const factory = this.costRegistry.get(name);
    if (typeof factory === "function") {
      return factory();
    }

    throw new ValidationError(`Unknown cost function: ${name}`, "OTHER");
  }

  /**
   * Gets a list of all available cost function names.
   *
   * @returns Array of cost function names
   */
  static getAvailableCosts(): string[] {
    this.initializeRegistry();
    const predefined = Array.from(this.costRegistry.keys());
    const custom = Array.from(this.customCosts.keys());
    return [...predefined, ...custom];
  }
}
