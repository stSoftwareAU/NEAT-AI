//! Text that has to read as JavaScript wrote it.

use neat_core::JsonValue;
use neat_core::js_json::write_string;

/// `JSON.stringify(value)`.
pub fn compact(value: &JsonValue) -> String {
    let mut out = String::new();
    value.write(&mut out);
    out
}

/// `JSON.stringify(value, null, 2)`.
pub fn pretty(value: &JsonValue) -> String {
    let mut out = String::new();
    write_pretty(value, 0, &mut out);
    out
}

/// `text.trim()`. JavaScript also trims the byte order mark, and leaves the
/// next-line character that Rust would trim.
pub fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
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
    fn pretty_reads_as_javascript_writes_it() {
        let text = r#"{"a":[],"b":{},"c":[1,{"d":"\"é"}],"e":1e21,"f":null}"#;
        let expected = "{\n  \"a\": [],\n  \"b\": {},\n  \"c\": [\n    1,\n    {\n      \"d\": \"\\\"é\"\n    }\n  ],\n  \"e\": 1e+21,\n  \"f\": null\n}";
        let value = JsonValue::parse(text).expect("the text is JSON");
        assert_eq!(pretty(&value), expected);
    }
}
