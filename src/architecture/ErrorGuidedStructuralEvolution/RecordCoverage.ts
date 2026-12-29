/**
 * What the record phase achieved, carried on a `skipped-record-coverage`
 * result so the skip is explainable without the node log (GRQ #5914).
 */
export interface RecordCoverageReport {
  /** Files fully processed. */
  filesProcessed: number;
  /** The planned (shuffled-prefix) file set coverage was measured against. */
  fileSetSize: number;
  /** All binary files discovered. */
  totalFiles: number;
  recordsProcessed: number;
  coverageFraction: number;
  /**
   * The full-list projection that triggered narrowing, or the last ready
   * projection; null if never ready.
   */
  projectedCoverageFraction: number | null;
  /** Measured records/sec over the whole record phase, if any. */
  recordsPerSec: number | null;
}
