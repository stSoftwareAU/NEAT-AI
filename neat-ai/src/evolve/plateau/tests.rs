use super::*;
use crate::options::Value;

fn plateau(window: u64) -> Plateau {
    let mut options = PlateauDetection::read(&Value::Undefined).unwrap();
    options.window_size = window;
    options.enabled = true;
    Plateau::new(options)
}

fn heard(window: u64, scores: &[f64]) -> Plateau {
    let mut plateau = plateau(window);
    for score in scores {
        plateau.record(*score);
    }
    plateau
}

#[test]
fn a_score_is_flat_only_after_a_whole_window() {
    let mut plateau = plateau(3);
    for generations in [0, 0, 1, 2, 3] {
        plateau.record(-0.5);
        assert_eq!(plateau.generations(), generations);
        assert_eq!(plateau.is_flat(), generations > 0);
    }
    assert_eq!(plateau.multiplier(), 2.0);
}

#[test]
fn a_rise_ends_a_plateau() {
    let mut plateau = heard(3, &[-0.5, -0.5, -0.5, -0.4]);
    assert_eq!((plateau.generations(), plateau.is_flat()), (0, false));
    assert_eq!(plateau.multiplier(), 0.8);
    // The rise is out of the window again.
    plateau.record(-0.4);
    assert!(!plateau.is_flat());
    plateau.record(-0.4);
    assert_eq!(plateau.generations(), 1);
}

#[test]
fn a_slow_rise_changes_nothing() {
    let plateau = heard(2, &[-1.0, -0.995]);
    assert!((plateau.rate().unwrap() - 0.005).abs() < 1e-12);
    assert_eq!((plateau.is_flat(), plateau.multiplier()), (false, 1.0));
}

#[test]
fn the_rate_is_a_share_of_the_first_score_unless_that_is_nothing() {
    assert_eq!(heard(3, &[1.0, 2.0]).rate(), None);
    assert_eq!(heard(3, &[9.0, -2.0, 5.0, -1.0]).rate(), Some(0.5));
    assert_eq!(heard(2, &[0.0, 0.25]).rate(), Some(0.25));
}

#[test]
fn one_that_is_off_counts_and_does_nothing() {
    let mut options = plateau(2).options;
    options.enabled = false;
    let mut plateau = Plateau::new(options);
    plateau.record(1.0);
    plateau.record(1.0);
    assert_eq!((plateau.generations(), plateau.is_flat()), (1, false));
    plateau.record(9.0);
    assert_eq!(plateau.multiplier(), 1.0);
}
