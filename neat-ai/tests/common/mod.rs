//! What the cache tests share.

// Each test file uses its own part of this.
#![allow(dead_code)]

pub mod scripted;

use std::collections::BTreeMap;
use std::fs;

use neat_ai::discovery::cache_entry::Attempt;
use neat_ai::discovery::cache_key::Candidate;
use neat_core::{JsonObject, JsonValue};

/// The recorded cases of one cache. The candidates have the same names in both.
pub fn cases(cache: &str) -> JsonValue {
    fixture(&format!("discovery/{cache}/cases.json"))
}

/// A file of recorded cases.
pub fn fixture(file: &str) -> JsonValue {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures");
    let text = fs::read_to_string(format!("{folder}/{file}"));
    let text = text.expect("the recorded cases are in the repository");
    JsonValue::parse(&text).expect("the recorded cases are JSON")
}

pub fn list<'a>(cases: &'a JsonValue, name: &str) -> &'a [JsonValue] {
    let list = cases.as_object().and_then(|cases| cases.get(name));
    let list = list.and_then(JsonValue::as_array).unwrap_or_default();
    assert!(!list.is_empty(), "there are no recorded {name}");
    list
}

pub fn fields(value: &JsonValue) -> &JsonObject {
    value.as_object().expect("an object")
}

pub fn text<'a>(case: &'a JsonObject, name: &str) -> &'a str {
    let value = case.get(name).and_then(JsonValue::as_str);
    value.unwrap_or_else(|| panic!("no text named {name}"))
}

pub fn number(value: Option<&JsonValue>) -> f64 {
    value.and_then(JsonValue::as_number).expect("a number")
}

pub fn given<'a>(case: &'a JsonObject, name: &str) -> Option<&'a JsonValue> {
    case.get(name)
        .filter(|value| !matches!(value, JsonValue::Null))
}

pub fn candidate(case: &JsonObject) -> Candidate<'_> {
    Candidate {
        change: fields(case.get("change").expect("a change")),
        creature: fields(case.get("creature").expect("a creature")),
    }
}

/// The recorded attempt at a candidate.
pub fn attempt(case: &JsonObject) -> Attempt<'_> {
    Attempt {
        candidate: candidate(case),
        base: given(case, "base").and_then(JsonValue::as_object),
        metadata: fields(case.get("metadata").expect("metadata")),
        discovery_version: given(case, "discoveryVersion").and_then(JsonValue::as_str),
        rust_request: given(case, "rustRequest"),
    }
}

/// `value` as text, with the fields of every object in the order of their names.
pub fn sorted(value: &JsonValue) -> String {
    match value {
        JsonValue::Object(object) => {
            let fields: BTreeMap<_, _> = object.iter().map(|(k, v)| (k, sorted(v))).collect();
            format!("{fields:?}")
        }
        JsonValue::Array(items) => {
            format!("{:?}", items.iter().map(sorted).collect::<Vec<_>>())
        }
        _ => value.to_string(),
    }
}
