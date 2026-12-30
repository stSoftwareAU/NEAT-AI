/** Which phase a discovery is in, for the log when it fails. */
export class PhaseDiagnostics {
  #currentPhase: string;

  constructor(initialPhase: string) {
    this.#currentPhase = initialPhase;
  }

  enterPhase(phase: string): void {
    this.#currentPhase = phase;
  }

  getCurrentPhase(): string {
    return this.#currentPhase;
  }
}
