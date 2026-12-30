//! How the scorer that runs as a program of its own is set up. An option wins
//! over the environment, and the environment over the default.

use std::collections::BTreeMap;

use neat_core::js_json::JsonValue;

use super::environment::Environment;
use super::rules::{Rule, ToJson, count, options, truthy};
use super::value::{Value, parse_number};
use crate::Error;
use crate::error::Refusal;

options! {
    /// The scorer that runs as a program of its own.
    pub struct RustScorer(usual: &RustScorer) {
        /// Whether it is used. `NEAT_AI_RUST_SCORER_ENABLED` in the
        /// environment.
        enabled: bool = "enabled", truthy(usual.enabled);
        /// The program. `NEAT_AI_RUST_SCORER_BINARY_PATH`.
        binary_path: String = "binaryPath", |value: &Value| {
            let given = super::rules::text("rustScorer.binaryPath")(value)?;
            Ok(given.unwrap_or_else(|| usual.binary_path.clone()))
        };
        /// The longest that one call may take. 0 is no limit.
        /// `NEAT_AI_RUST_SCORER_TIMEOUT_MS`.
        timeout_ms: u64 = "timeoutMs", count("Rust scorer timeoutMs", usual.timeout_ms, 0);
        /// The variables that the program gets besides ours.
        /// `NEAT_AI_RUST_SCORER_ENV`, a JSON object.
        env: BTreeMap<String, String> = "env", |value: &Value| variables(value, &usual.env);
        /// Scores a folder of creatures in one call.
        /// `NEAT_AI_RUST_SCORER_BATCH`.
        batch: bool = "batch", truthy(usual.batch);
    }
}

impl RustScorer {
    /// The scorer that `given` asks for, with the rest from the environment.
    ///
    /// # Errors
    /// [`Error::Option`] when a setting cannot be used, or asks for the
    /// scoring in TypeScript that is gone.
    pub fn resolve(given: &Value, env: &Environment) -> Result<Self, Error> {
        let usual = Self::from_environment(env)?;
        refuse_not_strict(
            *given.get("strict") == Value::Bool(false),
            "rustScorer.strict = false",
        )?;
        Self::read(given, &usual)
    }

    fn from_environment(env: &Environment) -> Result<Self, Error> {
        let flag = |name| env.text(name).and_then(yes_or_no);
        let timeout_ms = env
            .text("NEAT_AI_RUST_SCORER_TIMEOUT_MS")
            .and_then(parse_number)
            .filter(|ms| ms.is_finite());
        let path = env.text("NEAT_AI_RUST_SCORER_BINARY_PATH");
        let usual = Self {
            enabled: flag("NEAT_AI_RUST_SCORER_ENABLED").unwrap_or(false),
            binary_path: path.unwrap_or("rust_scorer").to_string(),
            // A number below zero saturates to no limit.
            timeout_ms: timeout_ms.unwrap_or(0.0) as u64,
            env: env
                .text("NEAT_AI_RUST_SCORER_ENV")
                .map(variables_from_json)
                .unwrap_or_default(),
            batch: flag("NEAT_AI_RUST_SCORER_BATCH").unwrap_or(true),
        };
        refuse_not_strict(
            flag("NEAT_AI_RUST_SCORER_STRICT") == Some(false),
            "NEAT_AI_RUST_SCORER_STRICT=0",
        )?;
        Ok(usual)
    }
}

/// Carrying on after the scorer fails is no longer possible, so whoever asks
/// for it has to hear that.
fn refuse_not_strict(asked: bool, how: &str) -> Result<(), Error> {
    if !asked {
        return Ok(());
    }
    Err(Error::option(
        Refusal::CrossField,
        format!(
            "{how} is no longer supported (Issue #3871): the TypeScript/WASM dataset-scoring \
             fallback was deleted, so a rust_scorer failure is always fatal. Remove the setting, \
             and fix the scorer fault instead."
        ),
    ))
}

fn yes_or_no(text: &str) -> Option<bool> {
    match crate::js_text::trim(text).to_lowercase().as_str() {
        "1" | "true" | "yes" => Some(true),
        "0" | "false" | "no" => Some(false),
        _ => None,
    }
}

/// The text settings of a JSON object. Anything else in the environment is
/// passed over.
fn variables_from_json(json: &str) -> BTreeMap<String, String> {
    let Some(JsonValue::Object(given)) = JsonValue::parse(json).ok() else {
        return BTreeMap::new();
    };
    let texts = given.iter().filter_map(|(name, value)| {
        let value = value.as_str()?;
        Some((name.to_string(), value.to_string()))
    });
    texts.collect()
}

/// The variables given, which replace the usual ones altogether.
fn variables(
    value: &Value,
    usual: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, Error> {
    let refuse = |what: &str, value: &Value| {
        let kind = value.kind();
        Error::option(
            Refusal::InvalidType,
            format!("rustScorer.env{what}, got: {kind}"),
        )
    };
    match value {
        Value::Undefined | Value::Null => Ok(usual.clone()),
        Value::Group(given) => {
            let given = given.iter().map(|(name, value)| match value {
                Value::Text(text) => Ok((name.clone(), text.clone())),
                other => Err(refuse(&format!(".{name} must be a string"), other)),
            });
            given.collect()
        }
        other => Err(refuse(" must be a map of variable name to text", other)),
    }
}
