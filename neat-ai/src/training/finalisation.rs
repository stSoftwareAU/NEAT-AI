//! Finalisation order and deadline boundaries. Structural operations stay with
//! the live-creature adapter, using the same WASM core as the rest of the run.

/// Next operation after the completed stage. A refusal ends optional compaction.
pub fn next(
    after: &str,
    expired: bool,
    synthetic: bool,
    compact: bool,
    refused: bool,
) -> Option<&'static str> {
    if !matches!(
        after,
        "start" | "prune" | "exactZero" | "compactUnused" | "compactVariants" | "validate"
    ) {
        return None;
    }
    if refused || after == "validate" {
        return Some("finish");
    }
    if expired {
        return Some("stopped");
    }
    Some(match after {
        "start" if synthetic => "prune",
        "start" | "prune" => "exactZero",
        "exactZero" => "compactUnused",
        "compactUnused" if !compact => "compactVariants",
        _ => "validate",
    })
}

/// Whether a selected compacted lineage still needs to spend its grace round.
pub fn age_compact(next: &str, compact: bool, already_aged: bool) -> bool {
    next == "finish" && compact && !already_aged
}

/// Chooses "safe", "aggressive" or "none"; safe wins ties and duplicate identities.
pub fn compact_choice(
    safe: Option<&str>,
    aggressive: Option<&str>,
    safe_score: Option<f64>,
    aggressive_score: Option<f64>,
) -> &'static str {
    match (safe, aggressive) {
        (None, None) => "none",
        (_, None) => "safe",
        (None, _) => "aggressive",
        (Some(safe), Some(aggressive)) => {
            if safe != aggressive
                && matches!((safe_score, aggressive_score),
                (Some(s), Some(a)) if s.is_finite() && a.is_finite() && a > s)
            {
                "aggressive"
            } else {
                "safe"
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{age_compact, compact_choice, next};

    #[test]
    fn full_and_empty_compaction_follow_the_reference_order() {
        assert_eq!(next("start", false, true, false, false), Some("prune"));
        assert_eq!(next("start", false, false, false, false), Some("exactZero"));
        assert_eq!(next("prune", false, true, false, false), Some("exactZero"));
        assert_eq!(
            next("exactZero", false, false, false, false),
            Some("compactUnused")
        );
        assert_eq!(
            next("compactUnused", false, false, false, false),
            Some("compactVariants")
        );
        assert_eq!(
            next("compactUnused", false, false, true, false),
            Some("validate")
        );
        assert_eq!(
            next("compactVariants", false, false, true, false),
            Some("validate")
        );
        assert_eq!(next("validate", false, false, true, false), Some("finish"));
    }

    #[test]
    fn every_unbounded_boundary_honours_expiry_including_successful_compaction() {
        for after in [
            "start",
            "prune",
            "exactZero",
            "compactUnused",
            "compactVariants",
        ] {
            for compact in [false, true] {
                assert_eq!(next(after, true, true, compact, false), Some("stopped"));
            }
        }
        // There is no unbounded work after validation.
        assert_eq!(next("validate", true, true, true, false), Some("finish"));
    }

    #[test]
    fn optional_refusals_retain_training_and_bad_stages_are_rejected() {
        assert_eq!(
            next("compactUnused", false, false, false, true),
            Some("finish")
        );
        assert_eq!(
            next("compactVariants", true, false, false, true),
            Some("finish")
        );
        assert_eq!(next("unknown", false, false, false, false), None);
        assert_eq!(next("unknown", false, false, false, true), None);
    }

    #[test]
    fn the_aggressive_copy_is_chosen_only_when_it_scores_higher() {
        let safe = Some("s");
        let other = Some("a");
        for (safe, aggressive, safe_score, aggressive_score, expected) in [
            (None, None, None, None, "none"),
            (safe, None, None, None, "safe"),
            (None, other, None, None, "aggressive"),
            (safe, safe, Some(1.0), Some(1000.0), "safe"),
            (safe, other, Some(1.0), Some(2.0), "aggressive"),
            (safe, other, Some(2.0), Some(1.0), "safe"),
            (safe, other, Some(1.0), Some(1.0), "safe"),
            (safe, other, None, Some(2.0), "safe"),
            (safe, other, Some(1.0), None, "safe"),
            (safe, other, Some(f64::NAN), Some(2.0), "safe"),
            (safe, other, Some(1.0), Some(f64::NAN), "safe"),
            (safe, other, Some(f64::NEG_INFINITY), Some(2.0), "safe"),
            (safe, other, Some(1.0), Some(f64::INFINITY), "safe"),
        ] {
            assert_eq!(
                compact_choice(safe, aggressive, safe_score, aggressive_score),
                expected,
                "{safe:?} {aggressive:?} {safe_score:?} {aggressive_score:?}"
            );
        }
    }

    #[test]
    fn only_a_finished_compacted_lineage_that_has_not_aged_is_aged() {
        for after in [
            "prune",
            "exactZero",
            "compactUnused",
            "compactVariants",
            "validate",
            "stopped",
        ] {
            for (compact, already_aged) in
                [(false, false), (false, true), (true, false), (true, true)]
            {
                assert!(!age_compact(after, compact, already_aged), "{after}");
            }
        }
        for (compact, already_aged, expected) in [
            (false, false, false),
            (false, true, false),
            (true, false, true),
            (true, true, false),
        ] {
            assert_eq!(
                age_compact("finish", compact, already_aged),
                expected,
                "{compact} {already_aged}"
            );
        }
    }
}
