//! Times as the log shows them.

/// The parts of `milliseconds`, longest first.
fn parts(milliseconds: f64) -> [(u64, &'static str); 7] {
    let nanoseconds = (milliseconds.abs() * 1e6) as u64;
    [
        (nanoseconds / 86_400_000_000_000, "d"),
        (nanoseconds / 3_600_000_000_000 % 24, "h"),
        (nanoseconds / 60_000_000_000 % 60, "m"),
        (nanoseconds / 1_000_000_000 % 60, "s"),
        (nanoseconds / 1_000_000 % 1000, "ms"),
        (nanoseconds / 1000 % 1000, "µs"),
        (nanoseconds % 1000, "ns"),
    ]
}

fn join(parts: impl Iterator<Item = (u64, &'static str)>) -> String {
    let parts: Vec<_> = parts
        .map(|(count, unit)| format!("{count}{unit}"))
        .collect();
    parts.join(" ")
}

/// `milliseconds` without the parts that are zero, such as `1m 5s`. Nothing at
/// all is an empty text.
pub(in crate::discovery) fn short(milliseconds: f64) -> String {
    let parts = parts(milliseconds).into_iter();
    join(parts.filter(|&(count, _)| count > 0))
}

/// `milliseconds` with every part.
pub(super) fn full(milliseconds: f64) -> String {
    join(parts(milliseconds).into_iter())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_time_is_written_part_by_part() {
        assert_eq!(short(0.0), "");
        assert_eq!(short(1_805_250.0), "30m 5s 250ms");
        assert_eq!(short(90_061_001.5), "1d 1h 1m 1s 1ms 500µs");
        assert_eq!(full(0.0), "0d 0h 0m 0s 0ms 0µs 0ns");
        assert_eq!(full(61_001.25), "0d 0h 1m 1s 1ms 250µs 0ns");
    }
}
