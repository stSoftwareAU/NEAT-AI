//! An option as the caller wrote it: any JavaScript value, because options
//! come from command lines, JSON files and TypeScript programs.

use std::str::FromStr;

use neat_core::js_json::{JsonObject, JsonValue, write_number};

use crate::error::Error;
use crate::js_text::{compact, trim};

/// One option, before it is checked.
#[derive(Debug, Clone, Default, PartialEq)]
pub enum Value {
    /// Not given. An option that is absent reads the same.
    #[default]
    Undefined,
    /// `null`.
    Null,
    /// `true` or `false`.
    Bool(bool),
    /// Any number, NaN and the infinities included.
    Number(f64),
    /// Text.
    Text(String),
    /// A list.
    List(Vec<Value>),
    /// Named settings, in the order given.
    Group(Vec<(String, Value)>),
    /// Something that no option takes, such as a function: its `typeof`.
    Other(String),
}

/// The key that marks a value JSON has no word for, as in `{"$js": "NaN"}`.
const TAG: &str = "$js";

impl FromStr for Value {
    type Err = Error;

    /// Reads the text of some JSON, as [`Value::from_json`] says.
    fn from_str(text: &str) -> Result<Self, Error> {
        let json = JsonValue::parse(text)
            .map_err(|cause| Error::invalid(format!("this is not JSON: {cause}")))?;
        Ok(Self::from_json(&json))
    }
}

impl Value {
    /// Reads JSON, where `{"$js": "NaN"}` stands for what JSON cannot say:
    /// `NaN`, `Infinity`, `-Infinity`, `-0`, `undefined`, or the `typeof` of
    /// anything else.
    pub fn from_json(json: &JsonValue) -> Self {
        match json {
            JsonValue::Null => Self::Null,
            JsonValue::Bool(value) => Self::Bool(*value),
            JsonValue::Number(value) => Self::Number(*value),
            JsonValue::String(value) => Self::Text(value.clone()),
            JsonValue::Array(items) => Self::List(items.iter().map(Self::from_json).collect()),
            JsonValue::Object(object) => match object.get(TAG).and_then(JsonValue::as_str) {
                Some("undefined") => Self::Undefined,
                Some("NaN") => Self::Number(f64::NAN),
                Some("Infinity") => Self::Number(f64::INFINITY),
                Some("-Infinity") => Self::Number(f64::NEG_INFINITY),
                Some("-0") => Self::Number(-0.0),
                Some(kind) => Self::Other(kind.to_string()),
                None => Self::Group(named(object)),
            },
        }
    }

    /// The setting `name` of a group. Anything else has no settings.
    pub(crate) fn get(&self, name: &str) -> &Self {
        const ABSENT: &Value = &Value::Undefined;
        match self {
            Self::Group(settings) => settings
                .iter()
                .rev()
                .find(|(key, _)| key == name)
                .map_or(ABSENT, |(_, value)| value),
            _ => ABSENT,
        }
    }

    /// Whether the group has the setting `name`, whatever it is.
    pub(super) fn has(&self, name: &str) -> bool {
        matches!(self, Self::Group(settings) if settings.iter().any(|(key, _)| key == name))
    }

    /// Whether the option was left out, or given as `null`.
    pub(super) const fn is_nullish(&self) -> bool {
        matches!(self, Self::Undefined | Self::Null)
    }

    /// Whether JavaScript takes the value for true in an `if`.
    pub(super) fn is_truthy(&self) -> bool {
        match self {
            Self::Undefined | Self::Null => false,
            Self::Bool(value) => *value,
            Self::Number(value) => *value != 0.0 && !value.is_nan(),
            Self::Text(value) => !value.is_empty(),
            Self::List(_) | Self::Group(_) | Self::Other(_) => true,
        }
    }

    /// The text, when this is text.
    pub(crate) fn as_text(&self) -> Option<&str> {
        match self {
            Self::Text(value) => Some(value),
            _ => None,
        }
    }

    /// JavaScript's `typeof`.
    pub(super) fn kind(&self) -> &str {
        match self {
            Self::Undefined => "undefined",
            Self::Null | Self::List(_) | Self::Group(_) => "object",
            Self::Bool(_) => "boolean",
            Self::Number(_) => "number",
            Self::Text(_) => "string",
            Self::Other(kind) => kind,
        }
    }

    /// `JSON.stringify(value)`, for a message.
    pub(crate) fn quoted(&self) -> String {
        compact(&self.to_json())
    }

    /// `String(value)`, for a message.
    pub(super) fn shown(&self) -> String {
        match self {
            Self::Text(value) => value.clone(),
            Self::Number(value) => number(*value),
            Self::List(items) => {
                let items = items.iter().map(|item| match item {
                    Self::Undefined | Self::Null => String::new(),
                    item => item.shown(),
                });
                items.collect::<Vec<_>>().join(",")
            }
            Self::Group(_) => "[object Object]".to_string(),
            Self::Bool(value) => value.to_string(),
            Self::Null => "null".to_string(),
            Self::Undefined => "undefined".to_string(),
            Self::Other(kind) => kind.clone(),
        }
    }

    pub(crate) fn to_json(&self) -> JsonValue {
        match self {
            Self::Undefined | Self::Null | Self::Other(_) => JsonValue::Null,
            Self::Bool(value) => JsonValue::Bool(*value),
            Self::Number(value) => JsonValue::Number(*value),
            Self::Text(value) => JsonValue::String(value.clone()),
            Self::List(items) => JsonValue::Array(items.iter().map(Self::to_json).collect()),
            Self::Group(settings) => {
                let given = settings
                    .iter()
                    .filter(|(_, value)| *value != Self::Undefined);
                let given = given.map(|(name, value)| (name.clone(), value.to_json()));
                JsonValue::Object(JsonObject::from_pairs(given))
            }
        }
    }
}

fn named(object: &JsonObject) -> Vec<(String, Value)> {
    object
        .iter()
        .map(|(name, value)| (name.to_string(), Value::from_json(value)))
        .collect()
}

impl From<bool> for Value {
    fn from(value: bool) -> Self {
        Self::Bool(value)
    }
}

impl From<f64> for Value {
    fn from(value: f64) -> Self {
        Self::Number(value)
    }
}

impl From<u32> for Value {
    fn from(value: u32) -> Self {
        Self::Number(f64::from(value))
    }
}

impl From<&str> for Value {
    fn from(value: &str) -> Self {
        Self::Text(value.to_string())
    }
}

/// `String(value)` for a number.
pub(super) fn number(value: f64) -> String {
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

/// `Number(text)`, which takes spaces around the number, `0x`, `0o` and `0b`,
/// and reads nothing as zero. `None` is JavaScript's NaN.
pub(crate) fn parse_number(text: &str) -> Option<f64> {
    let text = trim(text);
    if text.is_empty() {
        return Some(0.0);
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = strip_prefix_ignoring_case(text, prefix) {
            let digits: Option<Vec<u32>> =
                digits.chars().map(|digit| digit.to_digit(radix)).collect();
            return digits.filter(|digits| !digits.is_empty()).map(|digits| {
                let radix = f64::from(radix);
                digits.into_iter().fold(0.0_f64, |value, digit| {
                    value.mul_add(radix, f64::from(digit))
                })
            });
        }
    }
    match text.trim_start_matches(['+', '-']) {
        "Infinity" if text.len() <= "-Infinity".len() => Some(if text.starts_with('-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        }),
        // Rust's own parser also takes the words "inf" and "nan".
        rest if rest.starts_with(|first: char| first.is_ascii_digit() || first == '.') => {
            text.parse().ok()
        }
        _ => None,
    }
}

fn strip_prefix_ignoring_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &text[prefix.len()..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_in_text_read_as_javascript_reads_them() {
        for (text, expected) in [
            ("", Some(0.0)),
            (" \u{feff}7\n", Some(7.0)),
            ("+1.5e3", Some(1500.0)),
            (".5", Some(0.5)),
            ("5.", Some(5.0)),
            ("0x1F", Some(31.0)),
            ("0B101", Some(5.0)),
            ("0o17", Some(15.0)),
            ("0x", None),
            ("0xg", None),
            ("-0x1", None),
            ("-Infinity", Some(f64::NEG_INFINITY)),
            ("+-Infinity", None),
            ("infinity", None),
            ("inf", None),
            ("nan", None),
            ("--1", None),
            ("1_000", None),
            ("1 2", None),
            ("1e", None),
            (".", None),
        ] {
            assert_eq!(parse_number(text), expected, "{text:?}");
        }
    }

    #[test]
    fn options_are_read_from_text() {
        let options: Value = r#"{"seed": 7}"#.parse().expect("the text is JSON");
        assert_eq!(options.get("seed"), &Value::Number(7.0));
        let refused = "{seed: 7}".parse::<Value>().expect_err("a name has quotes");
        assert!(
            refused.to_string().contains("this is not JSON"),
            "{refused}"
        );
    }

    #[test]
    fn a_tag_stands_for_what_json_cannot_say() {
        let json = r#"[{"$js":"undefined"},{"$js":"-0"},{"$js":"function"},{"a":null}]"#;
        let Ok(Value::List(items)) = json.parse() else {
            panic!("a list is a list");
        };
        assert_eq!(items[0], Value::Undefined);
        assert!(matches!(items[1], Value::Number(zero) if zero.is_sign_negative()));
        assert_eq!(items[2].kind(), "function");
        assert_eq!(items[3].get("a"), &Value::Null);
        assert_eq!(items[3].get("b"), &Value::Undefined);
    }
}
