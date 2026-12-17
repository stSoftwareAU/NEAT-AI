import type { ActivationInterface } from "@methods/activations/ActivationInterface.ts";
import { Activations } from "@methods/activations/Activations.ts";
import type { ActivationRange } from "@propagate/ActivationRange.ts";
import { squash } from "@wasm/ActivationMethods.ts";

/**
 * Replay the exact activation values during backpropagation.
 */
export class ReplaySquash implements ActivationInterface {
  private name: string;
  private source: ActivationInterface;
  constructor(name: string, source: ActivationInterface) {
    // Replace invalid chars with underscore
    let sanitized = name.replace(/[^a-zA-Z0-9_$]/g, "_");

    // If the name starts with a digit, prefix with 'f_'
    if (/^\d/.test(sanitized)) {
      sanitized = "f_" + sanitized;
    }
    this.name = sanitized;
    this.playback = false;
    this.playbackMap = new Map();
    this.range = source.range;
    this.source = source;

    Activations.register(this, {});
  }

  public mutationProbability = 0;

  playback: boolean = false;

  private playbackMap: Map<string, { sum: number; count: number }>;

  public readonly range: ActivationRange;

  getName(): string {
    return this.name;
  }

  wasmAliasName(): string {
    return this.source.getName();
  }

  squash(x: number): number {
    if (this.playback) {
      const playbackValue = this.playbackMap.get(x.toPrecision(6));
      if (playbackValue !== undefined) {
        const averageTargetActivation = playbackValue.sum / playbackValue.count;
        console.info(
          `playback value: ${averageTargetActivation} found for ${
            x.toPrecision(6)
          }`,
        );
        return averageTargetActivation;
      } else {
        console.info(`No playback value found for ${x.toPrecision(6)}`);
      }
    }

    return squash(this.source.getName(), x);
  }

  calculateError(
    _currentActivation: number,
    targetActivation: number,
    currentValue: number,
  ): number {
    const rounded = currentValue.toPrecision(6);
    const existing = this.playbackMap.get(rounded);
    if (existing) {
      existing.sum += targetActivation;
      existing.count += 1;
    } else {
      this.playbackMap.set(rounded, { sum: targetActivation, count: 1 });
    }
    return 0;
  }
}
