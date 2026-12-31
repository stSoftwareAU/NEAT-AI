//! The settings of one run, filled in and held to their limits.

use crate::budget::{Allowance, is_overdue};

/// What the caller asked for. `None` takes the default.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct SettingsOptions {
    /// How many epochs to train.
    pub iterations: Option<f64>,
    /// The error that is good enough.
    pub target_error: Option<f64>,
    /// The share of records to train on.
    pub training_sample_rate: Option<f64>,
    /// How long the run may take, from now, in minutes.
    pub training_time_out_minutes: Option<f64>,
    /// The time the run must stop by, however long it waited to start.
    pub hard_deadline_ts: Option<f64>,
}

/// The settings a run goes by.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Settings {
    /// Epochs, at least one.
    pub iterations: f64,
    /// Above zero.
    pub target_error: f64,
    /// Above zero and at most one.
    pub training_sample_rate: f64,
    /// When the run is out of time, or zero for never.
    pub timeout_ts: f64,
}

/// The one time a run stops at: `minutes` after `now` or `hard_deadline_ts`,
/// whichever comes first. Zero means never.
pub fn timeout_ts(now: f64, minutes: Option<f64>, hard_deadline_ts: Option<f64>) -> f64 {
    let given = |number: &f64| *number > 0.0;
    let allowance = minutes
        .filter(given)
        .map_or(Allowance::Unlimited, Allowance::Minutes);
    allowance
        .deadline(now, hard_deadline_ts.filter(given))
        .unwrap_or(0.0)
}

/// Whether a run is out of time at `now`. A `timeout_ts` of zero is never.
pub fn is_past(now: f64, timeout_ts: f64) -> bool {
    is_overdue(now, (timeout_ts > 0.0).then_some(timeout_ts), 0.0)
}

/// Fills in `options` for a run that is set up at `now`.
pub fn resolve(now: f64, options: &SettingsOptions) -> Settings {
    Settings {
        // Zero takes the default, as it did in TypeScript.
        iterations: options
            .iterations
            .filter(|&iterations| iterations != 0.0)
            .map_or(2.0, |iterations| iterations.max(1.0)),
        target_error: options
            .target_error
            .map_or(0.05, |error| error.max(0.000_000_1)),
        training_sample_rate: options
            .training_sample_rate
            .map_or(1.0, |rate| rate.clamp(0.0001, 1.0)),
        timeout_ts: timeout_ts(
            now,
            options.training_time_out_minutes,
            options.hard_deadline_ts,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_earlier_time_limit_wins() {
        for (minutes, hard, expected) in [
            (Some(2.0), Some(50_000.0), 50_000.0),
            (Some(2.0), Some(500_000.0), 121_000.0),
            (None, Some(50_000.0), 50_000.0),
            (Some(2.0), None, 121_000.0),
            (Some(2.0), Some(0.0), 121_000.0),
            (None, None, 0.0),
            // Already past.
            (Some(2.0), Some(10.0), 10.0),
            (Some(-1.0), None, 0.0),
            (Some(-1.0), Some(50_000.0), 50_000.0),
            (Some(0.0), Some(50_000.0), 50_000.0),
            (Some(0.0), None, 0.0),
            (Some(0.0), Some(0.0), 0.0),
        ] {
            assert_eq!(
                timeout_ts(1000.0, minutes, hard),
                expected,
                "{minutes:?} {hard:?}"
            );
        }
    }

    #[test]
    fn a_run_is_past_its_time_only_after_it() {
        for (now, timeout_ts, expected) in [
            (1000.0, 0.0, false),
            (999.0, 1000.0, false),
            (1000.0, 1000.0, false),
            (1001.0, 1000.0, true),
        ] {
            assert_eq!(is_past(now, timeout_ts), expected, "{now} {timeout_ts}");
        }
    }

    #[test]
    fn what_is_left_out_takes_its_default() {
        let expected = Settings {
            iterations: 2.0,
            target_error: 0.05,
            training_sample_rate: 1.0,
            timeout_ts: 0.0,
        };
        assert_eq!(resolve(1000.0, &SettingsOptions::default()), expected);
    }

    #[test]
    fn what_is_asked_for_is_held_to_its_limits() {
        for (asked, iterations, target_error, rate) in [
            (0.0, 2.0, 0.000_000_1, 0.0001),
            (-1.0, 1.0, 0.000_000_1, 0.0001),
            (0.000_000_01, 1.0, 0.000_000_1, 0.0001),
            (0.5, 1.0, 0.5, 0.5),
            (1.0, 1.0, 1.0, 1.0),
            (7.0, 7.0, 7.0, 1.0),
        ] {
            let options = SettingsOptions {
                iterations: Some(asked),
                target_error: Some(asked),
                training_sample_rate: Some(asked),
                training_time_out_minutes: Some(1.0),
                hard_deadline_ts: None,
            };
            let expected = Settings {
                iterations,
                target_error,
                training_sample_rate: rate,
                timeout_ts: 61_000.0,
            };
            assert_eq!(resolve(1000.0, &options), expected, "{asked}");
        }
    }
}
