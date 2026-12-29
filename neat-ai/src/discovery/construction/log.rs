//! What construction has to say, for the caller to write to its own log.

use crate::js_text::number as js;

/// How much a [`Line`] matters.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    /// Detail for whoever is looking into a problem.
    Debug,
    /// What happened, as planned.
    Info,
    /// A proposal that was dropped, or had to be repaired.
    Warn,
    /// Something that should never happen.
    Error,
}

impl Level {
    /// The name of the logger's method for this level.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Debug => "debug",
            Self::Info => "info",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

/// One line for the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    /// How much it matters.
    pub level: Level,
    /// What it says.
    pub text: String,
}

/// The lines so far, in order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Log {
    /// What was said.
    pub lines: Vec<Line>,
}

/// The largest weight or bias a creature may hold: JavaScript's
/// `Number.MAX_SAFE_INTEGER`.
pub const LIMIT: f64 = 9_007_199_254_740_991.0;

impl Log {
    pub(super) fn say(&mut self, level: Level, text: impl Into<String>) {
        let text = text.into();
        self.lines.push(Line { level, text });
    }

    pub(super) fn info(&mut self, text: impl Into<String>) {
        self.say(Level::Info, text);
    }

    pub(super) fn warn(&mut self, text: impl Into<String>) {
        self.say(Level::Warn, text);
    }

    /// `weight`, brought within [`LIMIT`]. `place` says where it was found.
    pub(super) fn clamp_weight(&mut self, weight: f64, place: &str) -> f64 {
        let clamped = clamp(weight);
        if clamped != weight && !weight.is_nan() {
            self.clamped("weight", place, weight, clamped);
        }
        clamped
    }

    /// `bias`, brought within [`LIMIT`]. `place` says where it was found.
    pub(super) fn clamp_bias(&mut self, bias: f64, place: &str) -> f64 {
        let clamped = clamp(bias);
        if clamped != bias && !bias.is_nan() {
            self.clamped("bias", place, bias, clamped);
        }
        clamped
    }

    fn clamped(&mut self, what: &str, place: &str, from: f64, to: f64) {
        let text = format!(
            "[OverflowGuard] Proactively clamped rustFfi.{what} ({place}): {} → {}",
            js(from),
            js(to)
        );
        self.say(Level::Debug, text);
    }
}

/// An infinite number stays as it is: the creature that would hold it is
/// refused, rather than given a number nobody chose.
fn clamp(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(-LIMIT, LIMIT)
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_out_of_range_is_brought_back_and_reported() {
        let mut log = Log::default();
        assert_eq!(log.clamp_weight(-1e300, "here"), -LIMIT);
        assert_eq!(log.clamp_bias(2.0 * LIMIT, "there"), LIMIT);
        assert_eq!(log.clamp_bias(-3.5, "there"), -3.5);
        let texts: Vec<_> = log.lines.iter().map(|line| line.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "[OverflowGuard] Proactively clamped rustFfi.weight (here): -1e+300 → -9007199254740991",
                "[OverflowGuard] Proactively clamped rustFfi.bias (there): 18014398509481982 → 9007199254740991",
            ]
        );
        assert!(log.lines.iter().all(|line| line.level == Level::Debug));
    }

    #[test]
    fn a_number_that_is_not_finite_is_left_for_the_creature_to_refuse() {
        let mut log = Log::default();
        assert!(log.clamp_weight(f64::NAN, "here").is_nan());
        assert_eq!(log.clamp_bias(f64::INFINITY, "here"), f64::INFINITY);
        assert_eq!(log, Log::default());
    }
}
