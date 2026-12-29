//! Text that has to read as JavaScript wrote it.

use neat_core::JsonValue;
use neat_core::js_json::{write_number, write_string};

/// `JSON.stringify(value)`.
pub fn compact(value: &JsonValue) -> String {
    let mut out = String::new();
    value.write(&mut out);
    out
}

/// A number as JavaScript prints it in a message, for a finite `value`.
pub fn number(value: f64) -> String {
    let mut out = String::new();
    write_number(value, &mut out);
    out
}

/// `text.trim()`.
pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// JavaScript's white space and line ends. Rust's differ by two characters.
fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `parseFloat(text)`, when it gives a finite number: the longest decimal
/// number that the text starts with.
pub fn parse_float(text: &str) -> Option<f64> {
    let text = text.trim_start_matches(is_space);
    let bytes = text.as_bytes();
    let digits_from = |from: usize| {
        let rest = bytes.get(from..).unwrap_or_default();
        rest.iter().take_while(|byte| byte.is_ascii_digit()).count()
    };
    let sign = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    let mut end = sign + digits_from(sign);
    if bytes.get(end) == Some(&b'.') {
        end += 1 + digits_from(end + 1);
    }
    // An exponent counts only when it has digits.
    if matches!(bytes.get(end), Some(b'e' | b'E')) {
        let from = end + 1 + usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
        let digits = digits_from(from);
        if digits > 0 {
            end = from + digits;
        }
    }
    // Rust refuses what has no digit, such as "" and "-.".
    text[..end]
        .parse()
        .ok()
        .filter(|value: &f64| value.is_finite())
}

/// `JSON.stringify(value, null, 2)`.
pub fn pretty(value: &JsonValue) -> String {
    let mut out = String::new();
    write_pretty(value, 0, &mut out);
    out
}

fn write_pretty(value: &JsonValue, depth: usize, out: &mut String) {
    match value {
        JsonValue::Array(items) if !items.is_empty() => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                start_line(index, depth + 1, out);
                write_pretty(item, depth + 1, out);
            }
            end_line(depth, out);
            out.push(']');
        }
        JsonValue::Object(object) if !object.is_empty() => {
            out.push('{');
            for (index, (key, item)) in object.iter().enumerate() {
                start_line(index, depth + 1, out);
                write_string(key, out);
                out.push_str(": ");
                write_pretty(item, depth + 1, out);
            }
            end_line(depth, out);
            out.push('}');
        }
        simple => simple.write(out),
    }
}

fn start_line(index: usize, depth: usize, out: &mut String) {
    if index > 0 {
        out.push(',');
    }
    end_line(depth, out);
}

fn end_line(depth: usize, out: &mut String) {
    out.push('\n');
    out.push_str(&"  ".repeat(depth));
}

/// `value.toExponential(places)`, for a finite `value`.
pub fn to_exponential(value: f64, places: usize) -> String {
    let sign = if value < 0.0 { "-" } else { "" };
    let (digits, exponent) = rounded(value, places + 1);
    format!("{sign}{}", exponential(&digits, exponent))
}

fn exponential(digits: &str, exponent: i32) -> String {
    let point = if digits.len() > 1 { "." } else { "" };
    format!("{}{point}{}e{exponent:+}", &digits[..1], &digits[1..])
}

/// `value.toPrecision(figures)`, for a finite `value`.
pub fn to_precision(value: f64, figures: usize) -> String {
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
///
/// Rust rounds a tie to the even digit and JavaScript rounds it up, so the
/// digits are rounded here, from the number written out in full.
fn rounded(value: f64, figures: usize) -> (String, i32) {
    // No f64 has more significant digits than this, so nothing is rounded yet.
    let text = format!("{:.770e}", value.abs());
    let (digits, exponent) = text.split_once('e').expect("{:e} writes an exponent");
    let mut exponent: i32 = exponent.parse().expect("{:e} writes a whole exponent");
    let digits = digits.replace('.', "").into_bytes();
    let mut kept = digits[..figures].to_vec();
    if digits[figures] >= b'5' {
        let nines = kept
            .iter()
            .rev()
            .take_while(|&&digit| digit == b'9')
            .count();
        let zeros_from = figures - nines;
        kept[zeros_from..].fill(b'0');
        if zeros_from == 0 {
            kept[0] = b'1';
            exponent += 1;
        } else {
            kept[zeros_from - 1] += 1;
        }
    }
    let kept = String::from_utf8(kept).expect("the digits are ASCII");
    (kept, exponent)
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
    fn parse_float_reads_as_javascript_reads_it() {
        for (text, expected) in [
            ("0.25", Some(0.25)),
            (" \t\u{feff}-3.5abc", Some(-3.5)),
            ("+.5", Some(0.5)),
            ("5.", Some(5.0)),
            ("1.2.3", Some(1.2)),
            ("2e3x", Some(2000.0)),
            ("2e-1", Some(0.2)),
            ("7e", Some(7.0)),
            ("7e+", Some(7.0)),
            ("0x10", Some(0.0)),
            ("", None),
            (".", None),
            ("-", None),
            ("e5", None),
            ("undefined", None),
            ("NaN", None),
            ("Infinity", None),
            ("-inf", None),
            ("1e999", None),
            ("\u{85}1", None),
        ] {
            assert_eq!(parse_float(text), expected, "{text:?}");
        }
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
    fn pretty_reads_as_javascript_writes_it() {
        let text = r#"{"a":[],"b":{},"c":[1,{"d":"\"é"}],"e":1e21,"f":null}"#;
        let expected = "{\n  \"a\": [],\n  \"b\": {},\n  \"c\": [\n    1,\n    {\n      \"d\": \"\\\"é\"\n    }\n  ],\n  \"e\": 1e+21,\n  \"f\": null\n}";
        let value = JsonValue::parse(text).expect("the text is JSON");
        assert_eq!(pretty(&value), expected);
    }
}
