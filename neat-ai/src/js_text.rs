//! Text that has to read as JavaScript wrote it.

use neat_core::JsonValue;
use neat_core::js_json::{write_number, write_string};

/// `JSON.stringify(value)`.
pub fn compact(value: &JsonValue) -> String {
    let mut out = String::new();
    value.write(&mut out);
    out
}

/// `JSON.stringify(value, null, 2)`.
pub fn pretty(value: &JsonValue) -> String {
    indented(value, 2)
}

/// `JSON.stringify(value, null, by)`.
pub fn indented(value: &JsonValue, by: usize) -> String {
    let mut out = String::new();
    write_pretty(value, &" ".repeat(by), 0, &mut out);
    out
}

/// `text.trim()`. JavaScript also trims the byte order mark, and leaves the
/// next-line character that Rust would trim.
pub fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

fn write_pretty(value: &JsonValue, by: &str, depth: usize, out: &mut String) {
    match value {
        JsonValue::Array(items) if !items.is_empty() => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                start_line(index, by, depth + 1, out);
                write_pretty(item, by, depth + 1, out);
            }
            end_line(by, depth, out);
            out.push(']');
        }
        JsonValue::Object(object) if !object.is_empty() => {
            out.push('{');
            for (index, (key, item)) in object.iter().enumerate() {
                start_line(index, by, depth + 1, out);
                write_string(key, out);
                out.push_str(": ");
                write_pretty(item, by, depth + 1, out);
            }
            end_line(by, depth, out);
            out.push('}');
        }
        simple => simple.write(out),
    }
}

fn start_line(index: usize, by: &str, depth: usize, out: &mut String) {
    if index > 0 {
        out.push(',');
    }
    end_line(by, depth, out);
}

fn end_line(by: &str, depth: usize, out: &mut String) {
    out.push('\n');
    out.push_str(&by.repeat(depth));
}

/// `Number.parseFloat(text)`: the number that `text` starts with. One that is
/// endless is none here.
pub fn parse_float(text: &str) -> Option<f64> {
    let text = text.trim_start();
    let digits = |from: usize| {
        let rest = text[from..].bytes();
        from + rest.take_while(u8::is_ascii_digit).count()
    };
    let start = usize::from(text.starts_with(['+', '-']));
    let mut end = digits(start);
    let mut count = end - start;
    if text[end..].starts_with('.') {
        let after = digits(end + 1);
        count += after - (end + 1);
        end = after;
    }
    if count == 0 {
        return None;
    }
    if text[end..].starts_with(['e', 'E']) {
        let sign = usize::from(text[end + 1..].starts_with(['+', '-']));
        let from = end + 1 + sign;
        if digits(from) > from {
            end = digits(from);
        }
    }
    text[..end]
        .parse()
        .ok()
        .filter(|value: &f64| value.is_finite())
}

/// `String(value)`.
pub fn number(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_string();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.to_string();
    }
    let mut text = String::new();
    write_number(value, &mut text);
    text
}

/// `value.toFixed(places)`.
pub fn to_fixed(value: f64, places: usize) -> String {
    if !value.is_finite() || value.abs() >= 1e21 {
        return number(value);
    }
    let sign = if value < 0.0 { "-" } else { "" };
    // No f64 has more decimals than this, so nothing is rounded yet.
    let text = format!("0{:.1074}", value.abs());
    let whole = text.len() - 1075;
    let digits = text.replace('.', "").into_bytes();
    let kept = round(&digits, whole + places);
    let from = usize::from(kept.starts_with('0') && whole > 1);
    let point = if places > 0 { "." } else { "" };
    format!("{sign}{}{point}{}", &kept[from..whole], &kept[whole..])
}

/// `value.toExponential(places)`.
pub fn to_exponential(value: f64, places: usize) -> String {
    if !value.is_finite() {
        return number(value);
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let (digits, exponent) = rounded(value, places + 1);
    format!("{sign}{}", exponential(&digits, exponent))
}

fn exponential(digits: &str, exponent: i32) -> String {
    let point = if digits.len() > 1 { "." } else { "" };
    format!("{}{point}{}e{exponent:+}", &digits[..1], &digits[1..])
}

/// `value.toPrecision(figures)`.
pub fn to_precision(value: f64, figures: usize) -> String {
    if !value.is_finite() {
        return number(value);
    }
    let sign = if value < 0.0 { "-" } else { "" };
    let (kept, exponent) = rounded(value, figures);
    if exponent < -6 || exponent >= figures as i32 {
        return format!("{sign}{}", exponential(&kept, exponent));
    }
    if exponent < 0 {
        let zeros = "0".repeat((-exponent - 1) as usize);
        return format!("{sign}0.{zeros}{kept}");
    }
    let whole = exponent as usize + 1;
    if whole == figures {
        return format!("{sign}{kept}");
    }
    format!("{sign}{}.{}", &kept[..whole], &kept[whole..])
}

/// The first `figures` digits of `value`, and the power of ten of the first.
fn rounded(value: f64, figures: usize) -> (String, i32) {
    // No f64 has more significant digits than this, so nothing is rounded yet.
    let text = format!("{:.770e}", value.abs());
    let (digits, exponent) = text.split_once('e').expect("{:e} writes an exponent");
    let exponent: i32 = exponent.parse().expect("{:e} writes a whole exponent");
    let digits = format!("0{}", digits.replace('.', ""));
    let mut kept = round(digits.as_bytes(), figures + 1);
    if kept.starts_with('0') {
        (kept.split_off(1), exponent)
    } else {
        kept.truncate(figures);
        (kept, exponent + 1)
    }
}

/// The first `keep` of `digits`, which start with a zero for what is carried.
///
/// Rust rounds a tie to the even digit and JavaScript rounds it up, so digits
/// are rounded here, from the number written out in full.
fn round(digits: &[u8], keep: usize) -> String {
    let mut kept = digits[..keep].to_vec();
    if digits[keep] >= b'5' {
        let last = kept.iter().rposition(|&digit| digit != b'9');
        let last = last.expect("the first digit is a zero");
        kept[last] += 1;
        kept[last + 1..].fill(b'0');
    }
    String::from_utf8(kept).expect("the digits are ASCII")
}

/// `number` with a comma between the thousands.
pub fn grouped(number: usize) -> String {
    let digits = number.to_string();
    let mut out = String::with_capacity(digits.len() * 4 / 3);
    for (at, digit) in digits.char_indices() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_precision_reads_as_javascript_writes_it() {
        for (value, expected) in [
            (0.0, "0.0000000"),
            (12345678.5, "12345679"),
            (-12345677.5, "-12345678"),
            (99999999.5, "1.0000000e+8"),
            (0.000001234567891, "0.0000012345679"),
            (1.234567891e-7, "1.2345679e-7"),
            (1e21, "1.0000000e+21"),
            (-0.125, "-0.12500000"),
            (1234.5, "1234.5000"),
            (9.99999999, "10.000000"),
        ] {
            assert_eq!(to_precision(value, 8), expected, "{value}");
        }
        assert_eq!(to_precision(25.0, 1), "3e+1");
    }

    #[test]
    fn parse_float_reads_what_javascript_reads() {
        for (text, value) in [
            ("0.25", 0.25),
            (" -1.5e-3 of all", -0.0015),
            ("+.5", 0.5),
            ("5.", 5.0),
            ("3e", 3.0),
            ("3e+x", 3.0),
            ("1.2.3", 1.2),
            ("0x10", 0.0),
        ] {
            assert_eq!(parse_float(text), Some(value), "{text}");
        }
        for text in ["", " ", ".", "-", "-.e1", "none", "Infinity", "1e999", "é"] {
            assert_eq!(parse_float(text), None, "{text}");
        }
    }

    #[test]
    fn trim_takes_off_what_javascript_takes_off() {
        assert_eq!(trim(" \t\u{feff}\u{a0}a b\u{2029}\n"), "a b");
        assert_eq!(trim("\u{85}a"), "\u{85}a");
    }

    #[test]
    fn to_exponential_reads_as_javascript_writes_it() {
        for (value, expected) in [
            (0.0, "0.00e+0"),
            (1.125, "1.13e+0"),
            (-0.001, "-1.00e-3"),
            (99950.0, "1.00e+5"),
            (1e-10, "1.00e-10"),
        ] {
            assert_eq!(to_exponential(value, 2), expected, "{value}");
        }
        assert_eq!(to_exponential(25.0, 0), "3e+1");
    }

    #[test]
    fn to_fixed_reads_as_javascript_writes_it() {
        for (value, places, expected) in [
            (0.0, 2, "0.00"),
            (0.125, 2, "0.13"),
            (1.005, 2, "1.00"),
            (-0.001, 2, "-0.00"),
            (99.95, 1, "100.0"),
            (9.5, 0, "10"),
            (0.5, 0, "1"),
            (1234.5678, 4, "1234.5678"),
            (1e21, 2, "1e+21"),
            (f64::NAN, 2, "NaN"),
            (f64::NEG_INFINITY, 2, "-Infinity"),
        ] {
            assert_eq!(to_fixed(value, places), expected, "{value}");
        }
    }

    #[test]
    fn pretty_reads_as_javascript_writes_it() {
        let text = r#"{"a":[],"b":{},"c":[1,{"d":"\"é"}],"e":1e21,"f":null}"#;
        let expected = "{\n  \"a\": [],\n  \"b\": {},\n  \"c\": [\n    1,\n    {\n      \"d\": \"\\\"é\"\n    }\n  ],\n  \"e\": 1e+21,\n  \"f\": null\n}";
        let value = JsonValue::parse(text).expect("the text is JSON");
        assert_eq!(pretty(&value), expected);
    }
}
