/**
 * Share of ModWeight / ModBias calls spent repairing an out-of-range value when
 * the candidate set holds one. The other half still mutate normally, so an
 * outlier selection that keeps being rejected cannot starve ordinary mutation.
 */
export const OUTLIER_REPAIR_SHARE = 0.5;
