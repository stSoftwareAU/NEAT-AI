//! The power of ten that a weight or bias is filed under.

use std::f64::consts::LN_10;

/// The exponent that stands for a weight of exactly zero.
pub const ZERO_EXPONENT: i32 = -999;

/// Digits after the decimal point that [`weight_exponent`] reads. A number just
/// below a power of ten falls short of it from the sixteenth digit on.
const DECIMALS: usize = 25;

/// The power of ten of `value`: -3 for 0.001, 2 for 500, and
/// [`ZERO_EXPONENT`] for zero.
///
/// This is `Math.floor(Math.log10(Math.abs(value)))` as JavaScript gives it,
/// because names of cache files already on disk were made that way. The two
/// differ from a plain power of ten in one place. `Math.log10` is the true
/// logarithm rounded to the nearest number, so a value a hair below 1000 has
/// the logarithm 3, and is filed with 1000. The C library's `log10` rounds a
/// few such values the other way, and differently on each system, so the hair
/// is measured here instead.
///
/// `value` must be finite.
pub fn weight_exponent(value: f64) -> i32 {
    if value == 0.0 {
        return ZERO_EXPONENT;
    }
    // "9.9999999999999982236431605e2": exact digits, on every system.
    let text = format!("{:.DECIMALS$e}", value.abs());
    let (digits, exponent) = text.split_once('e').expect("{:e} writes an exponent");
    let digits: u128 = digits.replace('.', "").parse().expect("{:e} writes digits");
    let exponent: i32 = exponent.parse().expect("{:e} writes a whole exponent");

    let next = exponent + 1;
    let ten = 10_u128.pow(DECIMALS as u32 + 1);
    let shortfall = (ten - digits) as f64 / ten as f64;
    // Half the step from `next` to the number below it, as a share of 10^next.
    let below = f64::from(next) - f64::from(next).next_down();
    if shortfall < below / 2.0 * LN_10 {
        next
    } else {
        exponent
    }
}
