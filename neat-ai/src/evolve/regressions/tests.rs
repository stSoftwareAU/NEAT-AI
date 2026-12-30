use super::*;

fn regressions(creature: u64, no_progress: u64, regressions: u64) -> Regressions {
    Regressions::new(Limits {
        creature,
        no_progress,
        regressions,
    })
}

fn hear(all: &mut Regressions, uuid: &str, effects: &[Effect]) {
    for effect in effects {
        all.record(uuid, *effect, Instant::now());
    }
}

use Effect::{Improvement, NoChange, Regression};

#[test]
fn a_creature_made_worse_twice_is_left_alone_until_it_gets_better() {
    let mut all = regressions(2, 0, 0);
    hear(&mut all, "a", &[Regression, NoChange]);
    assert_eq!(all.skip("a"), None);
    hear(&mut all, "a", &[Regression]);
    let skip = all.skip("a").unwrap();
    assert_eq!((skip.reason, skip.streak), (Reason::Creature, 2));
    assert_eq!(all.skip("b"), None);
    hear(&mut all, "a", &[Improvement]);
    assert_eq!(all.skip("a"), None);
}

#[test]
fn a_population_without_progress_is_tried_again_now_and_then() {
    let mut all = regressions(0, 3, 0);
    hear(&mut all, "a", &[Regression, NoChange]);
    assert_eq!(all.skip("b"), None);
    hear(&mut all, "b", &[NoChange]);
    let first = all.skip("c").unwrap();
    assert_eq!((first.reason, first.streak), (Reason::NoProgress, 3));
    assert!(first.is_first);
    for _ in 1..PROBE_AFTER {
        assert!(!all.skip("c").unwrap().is_first);
    }
    assert_eq!(all.skip("c"), None);
    hear(&mut all, "c", &[NoChange]);
    assert!(all.skip("c").unwrap().is_first);
    hear(&mut all, "c", &[Improvement]);
    assert_eq!(all.skip("c"), None);
}

#[test]
fn a_training_that_changes_nothing_ends_a_streak_of_regressions() {
    let mut all = regressions(0, 0, 2);
    hear(&mut all, "a", &[Regression, NoChange, Regression]);
    assert_eq!(all.skip("a"), None);
    hear(&mut all, "b", &[Regression]);
    assert_eq!(all.skip("a").unwrap().reason, Reason::Regressions);
}

#[test]
fn a_limit_of_nothing_never_stops_training() {
    let mut all = regressions(0, 0, 0);
    hear(&mut all, "a", &[Regression; 9]);
    assert_eq!(all.skip("a"), None);
}

#[test]
fn the_totals_count_every_training() {
    let mut all = regressions(1, 0, 0);
    assert_eq!(all.totals(), Totals::default());
    hear(
        &mut all,
        "a",
        &[Improvement, NoChange, Regression, Regression],
    );
    all.skip("a");
    let expected = Totals {
        improvements: 1,
        regressions: 2,
        no_change: 1,
        skipped: 1,
        regression_rate: 0.5,
    };
    assert_eq!(all.totals(), expected);
}

#[test]
fn only_old_creatures_are_forgotten() {
    let mut all = regressions(1, 0, 0);
    let start = Instant::now();
    all.record("old", Regression, start);
    let later = start + RETENTION + Duration::from_secs(1);
    for at in 1..MOST_CREATURES {
        all.record(&at.to_string(), Regression, later);
    }
    assert!(all.skip("old").is_some());
    all.record("one more", Regression, later);
    assert_eq!(all.skip("old"), None);
    assert!(all.skip("1").is_some());
}

#[test]
fn the_log_hears_of_the_first_training_left_out() {
    let mut all = regressions(0, 1, 0);
    hear(&mut all, "a", &[NoChange]);
    let skip = all.skip("0123456789abcdef").unwrap();
    let line = skip.line("0123456789abcdef", Colours(false));
    let expected = "Training 89abcdef skipped: population made no progress for 1 consecutive \
        training outcomes (threshold 1); training suppressed until an improvement or the next \
        probe. Total skipped: 1";
    assert_eq!(line, expected);
}
