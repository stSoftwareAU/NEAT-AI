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

#[cfg(test)]
mod tests {
    use super::next;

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
}
