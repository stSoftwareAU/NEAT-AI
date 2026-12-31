/**
 * What a discovery does as memory runs out.
 *
 * A run used to watch the heap and empty its caches as well (Issues #1565, #2381).
 * It keeps nothing there since Issue #4506, so the options for that are accepted
 * and change nothing.
 *
 * All fields are optional; defaults are applied in `createNeatConfig()`.
 */
export interface MemoryConfig {
  /**
   * Whether a discovery looks at the memory that is left.
   *
   * Defaults to true.
   */
  enabled?: boolean;

  /**
   * The fraction of the heap from which a discovery says that memory is short.
   *
   * Defaults to 0.70 (70%).
   */
  warningThreshold?: number;

  /**
   * The fraction of the heap from which a discovery ends early, with what it has.
   *
   * Defaults to 0.85 (85%).
   */
  criticalThreshold?: number;

  /** Nothing, since Issue #4506. Defaults to 0.90. */
  snapshotThreshold?: number;

  /** Nothing, since Issue #4506. Defaults to 10_000. */
  snapshotIntervalMs?: number;

  /** Nothing, since Issue #4506. Defaults to 5. */
  criticalBackoffBurst?: number;

  /** Nothing, since Issue #4506. Defaults to 10_000. */
  criticalBackoffWindowMs?: number;

  /** Nothing, since Issue #4506. Defaults to 60_000. */
  criticalBackoffCooldownMs?: number;

  /**
   * Off-heap (native/Rust) resident-set budget in bytes. Issue #3025.
   *
   * The discovery worker runs on a small default V8 heap (~269 MB), so after
   * the recording phase the V8 heap fraction sits near the critical threshold
   * even though the bulk of memory is native/Rust RSS with plenty of headroom.
   * A search would then mis-classify a healthy run as CRITICAL
   * and abort analysis (see GRQ-23).
   *
   * When this is `> 0`, a worker-V8-only CRITICAL sample no longer forces an
   * abort as long as resident-set size (RSS) stays within the budget. RSS
   * exceeding the budget still aborts (genuine OOM is never masked). When the
   * provider does not report RSS the guard falls back to the legacy V8-only
   * decision so missing telemetry can never silently disable the safeguard.
   *
   * Defaults to 0, which disables off-heap awareness and preserves the legacy
   * V8-only abort behaviour.
   */
  nativeBudgetBytes?: number;

  /**
   * Analysis-phase memory budget in megabytes handed to NEAT-AI-Discovery on
   * every neuron analysis (Issue #3432).
   *
   * Discovery exposes `maxAnalysisMemoryMb` (Discovery #1028): when the Rust
   * side sees its own allocator approach 90% of this budget it stops issuing
   * further work and returns the partial results gathered so far, instead of
   * growing the resident set until the host OOMs. Omitting the field means
   * **no Rust-side budget at all** — which is what NEAT-AI did before this
   * issue, and a contributor to the RSS spikes seen on discovery-heavy
   * `evolveDir` runs.
   *
   * The host cannot police this from TypeScript: JS cannot cancel the native
   * work once it is running, so the budget is the only
   * in-flight brake.
   *
   * Defaults to 0, which means "do not send a budget" and preserves the
   * previous unbounded behaviour.
   */
  maxAnalysisMemoryMb?: number;
}

/**
 * Required version of MemoryConfig with all fields populated.
 */
export type RequiredMemoryConfig = Required<MemoryConfig>;
