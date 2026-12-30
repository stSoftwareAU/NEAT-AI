//! The largest numbers a creature may hold.

use crate::discovery::log::{Level, Log};
use crate::js_text::number as js;

/// The largest weight or bias a creature may hold: JavaScript's
/// `Number.MAX_SAFE_INTEGER`.
pub const LIMIT: f64 = 9_007_199_254_740_991.0;

impl Log {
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
