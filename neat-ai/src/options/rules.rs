//! How one option is read: its default, what it takes and what it refuses.

use std::collections::BTreeMap;

use neat_core::js_json::{JsonObject, JsonValue};

use super::value::{Value, number as shown, parse_number};
use crate::Error;
use crate::error::Refusal;

/// Reads one option.
pub(super) trait Rule<T> {
    fn read(&self, value: &Value) -> Result<T, Error>;
}

/// Any function from the option to its setting is a rule.
impl<T, F: Fn(&Value) -> Result<T, Error>> Rule<T> for F {
    fn read(&self, value: &Value) -> Result<T, Error> {
        self(value)
    }
}

/// A number, or text that holds one. Messages call it `label`.
#[derive(Clone, Copy)]
pub(super) struct Number<'a> {
    label: &'a str,
    default: f64,
    whole: bool,
    min: Option<f64>,
    max: Option<f64>,
    above: Option<f64>,
    below: Option<f64>,
}

pub(super) const fn number(label: &str, default: f64) -> Number<'_> {
    Number {
        label,
        default,
        whole: false,
        min: None,
        max: None,
        above: None,
        below: None,
    }
}

/// A whole number of at least `min`.
pub(super) const fn count(label: &str, default: u64, min: u64) -> Number<'_> {
    let rule = number(label, default as f64).min(min as f64);
    Number {
        whole: true,
        ..rule
    }
}

/// A number from 0 to 1.
pub(super) const fn fraction(label: &str, default: f64) -> Number<'_> {
    number(label, default).min(0.0).max(1.0)
}

impl Number<'_> {
    pub(super) const fn min(mut self, min: f64) -> Self {
        self.min = Some(min);
        self
    }

    pub(super) const fn max(mut self, max: f64) -> Self {
        self.max = Some(max);
        self
    }

    /// More than `limit`, which itself is refused.
    pub(super) const fn above(mut self, limit: f64) -> Self {
        self.above = Some(limit);
        self
    }

    /// Less than `limit`, which itself is refused.
    pub(super) const fn below(mut self, limit: f64) -> Self {
        self.below = Some(limit);
        self
    }

    fn check(&self, value: &Value) -> Result<f64, Error> {
        let refuse = |why, must: &str, got: String| {
            let label = self.label;
            Error::option(why, format!("{label} must be {must}, got: {got}"))
        };
        let given = match value {
            Value::Undefined => return Ok(self.default),
            Value::Text(text) => finite_number(text)
                .ok_or_else(|| refuse(Refusal::NotFinite, "a number", value.quoted()))?,
            Value::Number(given) if given.is_finite() => *given,
            Value::Number(given) => {
                return Err(refuse(Refusal::NotFinite, "a finite number", shown(*given)));
            }
            _ => {
                let kind = value.kind().to_string();
                return Err(refuse(Refusal::InvalidType, "a number or string", kind));
            }
        };
        // `-0` reads as `0`.
        let given = given + 0.0;
        if self.whole && given.fract() != 0.0 {
            return Err(refuse(Refusal::NotInteger, "an integer", shown(given)));
        }
        let must =
            if self.min.is_some_and(|min| given < min) || self.max.is_some_and(|max| given > max) {
                match (self.min, self.max) {
                    (Some(min), Some(max)) => format!("between {} and {}", shown(min), shown(max)),
                    (Some(min), None) => format!("at least {}", shown(min)),
                    (_, max) => format!("at most {}", shown(max.unwrap_or(f64::INFINITY))),
                }
            } else if let Some(limit) = self.above.filter(|&limit| given <= limit) {
                format!("greater than {}", shown(limit))
            } else if let Some(limit) = self.below.filter(|&limit| given >= limit) {
                format!("less than {}", shown(limit))
            } else {
                return Ok(given);
            };
        Err(refuse(Refusal::OutOfRange, &must, shown(given)))
    }
}

impl Rule<f64> for Number<'_> {
    fn read(&self, value: &Value) -> Result<f64, Error> {
        self.check(value)
    }
}

impl Rule<u64> for Number<'_> {
    fn read(&self, value: &Value) -> Result<u64, Error> {
        self.check(value).map(|value| value as u64)
    }
}

/// The number that `text` holds. Blank text holds none, though JavaScript reads
/// it as zero.
fn finite_number(text: &str) -> Option<f64> {
    if crate::js_text::trim(text).is_empty() {
        return None;
    }
    parse_number(text).filter(|value| value.is_finite())
}

/// The fraction of records that discovery samples, or -1 to leave it off.
pub(super) fn sample_rate(value: &Value) -> Result<f64, Error> {
    let refuse = |why, must: &str, got: String| {
        Error::option(
            why,
            format!("Discovery sample rate must be {must}, got: {got}"),
        )
    };
    let range = "-1 (disabled) or between 0 and 1";
    let rate = match value {
        Value::Undefined => return Ok(0.2),
        Value::Text(text) => {
            finite_number(text).ok_or_else(|| refuse(Refusal::OutOfRange, range, value.quoted()))?
        }
        Value::Number(rate) if rate.is_finite() => *rate,
        Value::Number(rate) => return Err(refuse(Refusal::NotFinite, range, shown(*rate))),
        _ => {
            let kind = value.kind().to_string();
            return Err(refuse(Refusal::InvalidType, "a number or string", kind));
        }
    };
    if rate == -1.0 || (0.0..=1.0).contains(&rate) {
        return Ok(rate + 0.0);
    }
    Err(refuse(Refusal::OutOfRange, range, shown(rate)))
}

/// On or off. Anything but `true` and `false` leaves the default.
pub(super) fn switch(default: bool) -> impl Fn(&Value) -> Result<bool, Error> {
    move |value| {
        Ok(match value {
            Value::Bool(given) => *given,
            _ => default,
        })
    }
}

/// On or off, by whether JavaScript takes the value for true. `null` leaves
/// the default, as leaving the option out does.
pub(super) fn truthy(default: bool) -> impl Fn(&Value) -> Result<bool, Error> {
    move |value| {
        Ok(if value.is_nullish() {
            default
        } else {
            value.is_truthy()
        })
    }
}

/// As [`truthy`], but `null` turns the setting off.
pub(super) fn truthy_or_null(default: bool) -> impl Fn(&Value) -> Result<bool, Error> {
    move |value| {
        Ok(match value {
            Value::Undefined => default,
            given => given.is_truthy(),
        })
    }
}

/// On unless the option is exactly `false`.
pub(super) fn unless_false(value: &Value) -> Result<bool, Error> {
    Ok(*value != Value::Bool(false))
}

/// Text that may be left out.
pub(super) fn text(name: &'static str) -> impl Fn(&Value) -> Result<Option<String>, Error> {
    move |value| match value {
        Value::Undefined | Value::Null => Ok(None),
        Value::Text(text) => Ok(Some(text.clone())),
        other => Err(Error::option(
            Refusal::InvalidType,
            format!("{name} must be a string, got: {}", other.kind()),
        )),
    }
}

/// What was settled before the table was read.
pub(super) fn settled<T: Clone>(setting: &T) -> impl Fn(&Value) -> Result<T, Error> {
    move |_| Ok(setting.clone())
}

/// A list, and nothing at all as an empty one.
pub(super) fn list<'a>(name: &str, value: &'a Value) -> Result<&'a [Value], Error> {
    match value {
        Value::Undefined | Value::Null => Ok(&[]),
        Value::List(items) => Ok(items),
        other => Err(Error::option(
            Refusal::InvalidType,
            format!("{name} must be an array, got: {}", other.kind()),
        )),
    }
}

/// A setting, written as the TypeScript package reads it. `None` leaves the
/// name out.
pub(super) trait ToJson {
    fn to_json(&self) -> Option<JsonValue>;
}

impl ToJson for bool {
    fn to_json(&self) -> Option<JsonValue> {
        Some(JsonValue::Bool(*self))
    }
}

impl ToJson for f64 {
    fn to_json(&self) -> Option<JsonValue> {
        Some(JsonValue::Number(*self))
    }
}

impl ToJson for u64 {
    fn to_json(&self) -> Option<JsonValue> {
        Some(JsonValue::Number(*self as f64))
    }
}

impl ToJson for String {
    fn to_json(&self) -> Option<JsonValue> {
        Some(JsonValue::String(self.clone()))
    }
}

impl<T: ToJson> ToJson for Option<T> {
    fn to_json(&self) -> Option<JsonValue> {
        self.as_ref().and_then(T::to_json)
    }
}

impl<T: ToJson> ToJson for Vec<T> {
    fn to_json(&self) -> Option<JsonValue> {
        Some(JsonValue::Array(
            self.iter().filter_map(T::to_json).collect(),
        ))
    }
}

impl<T: ToJson> ToJson for BTreeMap<String, T> {
    fn to_json(&self) -> Option<JsonValue> {
        let settings = self.iter();
        let settings = settings.filter_map(|(name, value)| Some((name.clone(), value.to_json()?)));
        Some(JsonValue::Object(JsonObject::from_pairs(settings)))
    }
}

/// Declares a group of options once: each one's Rust name and type, the name
/// callers give it, and its [`Rule`].
///
/// They are read in the order declared, so the first that is wrong is the one
/// that the caller hears of. The name in brackets, where there is one, is what
/// the rules can see of the options read before the group.
macro_rules! options {
    (
        $(#[$about:meta])*
        pub struct $group:ident $(($seen:ident: $context:ty))? {
            $($(#[$meaning:meta])* $field:ident: $kind:ty = $name:literal, $rule:expr;)*
        }
    ) => {
        $(#[$about])*
        #[derive(Debug, Clone, PartialEq)]
        pub struct $group {
            $($(#[$meaning])* pub $field: $kind,)*
        }

        impl $group {
            pub(super) fn read(given: &Value $(, $seen: $context)?) -> Result<Self, Error> {
                Ok(Self {
                    $($field: Rule::<$kind>::read(&$rule, given.get($name))?,)*
                })
            }
        }

        impl $group {
            /// The settings under the names that callers give them. One that is
            /// left out has no name here either.
            pub fn to_json(&self) -> neat_core::js_json::JsonValue {
                let settings = [$(($name, ToJson::to_json(&self.$field)),)*];
                let settings = settings
                    .into_iter()
                    .filter_map(|(name, value)| Some((name.to_string(), value?)));
                neat_core::js_json::JsonValue::Object(
                    neat_core::js_json::JsonObject::from_pairs(settings),
                )
            }
        }

        impl ToJson for $group {
            fn to_json(&self) -> Option<neat_core::js_json::JsonValue> {
                Some(self.to_json())
            }
        }
    };
}
pub(super) use options;
