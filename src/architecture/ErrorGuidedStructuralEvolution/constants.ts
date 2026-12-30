/** How many samples to hold on to before they are written to disk. */
export const DEFAULT_RUST_FLUSH_RECORDS = 4_096;

/** How much memory the samples may take before they are written to disk. */
export const DEFAULT_RUST_FLUSH_BYTES = 50 * 1024 * 1024; // 50 MiB
