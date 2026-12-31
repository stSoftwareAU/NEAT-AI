use super::*;
use crate::options::Value;

const NOBODY: [usize; 0] = [];

fn options(change: impl FnOnce(&mut Racing)) -> Racing {
    let mut options = Racing::read(&Value::Undefined).expect("the usual options");
    options.enabled = true;
    change(&mut options);
    options
}

/// The creatures `a`, `b` and so on, with these errors after `records` records.
fn partials(errors: &[f64], records: f64) -> Vec<Partial> {
    let named = errors.iter().zip('a'..='z').enumerate();
    named
        .map(|(index, (&error, name))| Partial {
            index,
            key: name.to_string(),
            error,
            records,
        })
        .collect()
}

#[test]
fn a_creature_that_cannot_win_is_given_up() {
    let options = options(|_| {});
    let mut race = Race::new(&options, [], 1000, 2);
    assert_eq!(race.give_up(&partials(&[0.1, 0.95, 0.11], 400.0)), [1]);
    assert!(race.has_abandoned("b"));
    assert!(!race.has_abandoned("a"));
}

#[test]
fn a_creature_that_is_only_a_little_behind_stays() {
    let options = options(|_| {});
    let mut race = Race::new(&options, [], 1000, 2);
    let close = partials(&[0.5, 0.502, 0.503], 400.0);
    assert_eq!(race.give_up(&close), NOBODY);
}

#[test]
fn nobody_is_given_up_before_enough_records() {
    let options = options(|options| options.min_corpus_fraction = 0.2);
    let mut race = Race::new(&options, [], 1000, 2);
    let errors = [0.01, 0.99, 0.02];
    assert_eq!(race.give_up(&partials(&errors, 199.0)), NOBODY);
    assert_eq!(race.give_up(&partials(&errors, 200.0)), [1]);
}

#[test]
fn an_exempt_creature_and_the_leader_stay() {
    let options = options(|_| {});
    let mut race = Race::new(&options, ["b"], 1000, 2);
    let far_apart = partials(&[0.01, 0.99, 0.99, 0.98], 900.0);
    assert_eq!(race.give_up(&far_apart), [2, 3]);
}

#[test]
fn enough_creatures_stay_to_the_end() {
    let options = options(|_| {});
    let errors = partials(&[0.01, 0.9, 0.91, 0.92], 900.0);
    let left = |fewest| Race::new(&options, [], 1000, fewest).give_up(&errors);
    // The worst goes first, and of those as bad as each other the first.
    assert_eq!(left(3), [3]);
    assert_eq!(left(2), [2, 3]);
    assert_eq!(left(0), [2, 3], "never fewer than two");
    let equal = partials(&[0.01, 0.9, 0.9, 0.9], 900.0);
    assert_eq!(Race::new(&options, [], 1000, 3).give_up(&equal), [1]);
    assert_eq!(left(9), NOBODY);
}

#[test]
fn a_race_that_is_off_gives_nobody_up() {
    let options = options(|options| options.enabled = false);
    let mut race = Race::new(&options, [], 100, 2);
    assert_eq!(race.give_up(&partials(&[0.01, 99.0, 0.02], 100.0)), NOBODY);
}

#[test]
fn an_error_that_is_not_finite_is_the_worst() {
    let options = options(|_| {});
    for broken in [f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
        let mut race = Race::new(&options, [], 100, 2);
        assert_eq!(race.give_up(&partials(&[0.5, broken, 0.51], 100.0)), [1]);
    }
    // With no leader there is nothing to compare with.
    let mut race = Race::new(&options, [], 100, 2);
    assert_eq!(race.give_up(&partials(&[f64::NAN; 3], 100.0)), NOBODY);
}

#[test]
fn what_chance_explains_depends_on_the_records_and_the_options() {
    let of = |records: f64, confidence: f64, error_range: f64| {
        let options = options(|options| {
            options.confidence = confidence;
            options.error_range = error_range;
        });
        Race::new(&options, [], 1, 2).by_chance(records)
    };
    let usual = of(100.0, 0.01, 1.0);
    // sqrt(ln(2 / 0.01) / (2 * 100))
    assert!((usual - 0.162_762_363_071_872_92).abs() < 1e-15, "{usual}");
    assert!((of(400.0, 0.01, 1.0) - usual / 2.0).abs() < 1e-12);
    assert!((of(100.0, 0.01, 3.0) - usual * 3.0).abs() < 1e-12);
    assert!(of(100.0, 0.001, 1.0) > usual);
    assert!(of(0.0, 0.01, 1.0).is_infinite());
}

#[test]
fn a_summary_counts_what_was_saved() {
    let options = options(|_| {});
    let mut race = Race::new(&options, [], 1000, 2);
    let nothing = Summary {
        raced: 4,
        ..Summary::default()
    };
    assert_eq!(race.summary(4), nothing);
    race.give_up(&partials(&[0.01, 0.99, 0.99, 0.02], 500.0));
    // Two creatures missed 500 records each, out of 4 * 1000.
    let expected = Summary {
        abandoned: 2,
        raced: 4,
        mean_abandon_fraction: 0.5,
        records_saved_fraction: 0.25,
    };
    assert_eq!(race.summary(4), expected);
}

#[test]
fn those_given_up_rank_below_the_scored_by_their_errors() {
    let scores = below_the_scored(Some(0.5), &[(0.8, "a"), (0.4, "c"), (0.4, "b")]);
    assert_eq!(scores, [0.5 - 3.0 * GAP, 0.5 - 2.0 * GAP, 0.5 - GAP]);
    // One whose outputs are not finite is as bad as one whose scoring failed.
    let scores = below_the_scored(Some(0.5), &[(f64::NAN, "a"), (0.4, "b")]);
    assert_eq!(scores, [f64::NEG_INFINITY, 0.5 - GAP]);
}

#[test]
fn those_given_up_do_not_lead_when_nobody_has_a_score() {
    let scores = below_the_scored(None, &[(0.8, "a"), (0.4, "b")]);
    assert_eq!(scores, [f64::NEG_INFINITY; 2]);
}
