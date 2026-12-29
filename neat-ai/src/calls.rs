//! The calls that the TypeScript package makes, each a JSON object that names
//! itself under `call`.
//!
//! `src/utils/NeatAiLibrary.ts` is the other side of these. They go when the
//! TypeScript package does (NEAT-AI#4458).

use std::path::Path;
use std::time::{Duration, SystemTime};

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};

use crate::Error;
use crate::discovery::cache_eviction::{prune_cache, prune_obsolete};
use crate::discovery::cache_key::{Candidate, build_cache_key};
use crate::discovery::failure_cache::{self, Failure};
use crate::discovery::prediction_trace;
use crate::js_text::compact;
use crate::options::{self, Environment, Host, RustScorer, Value};

/// Answers `request` with JSON text.
pub fn answer(request: &str) -> Result<String, Error> {
    let request = JsonValue::parse(request)
        .map_err(|cause| Error::invalid(format!("the request is not JSON: {cause}")))?;
    let request = Request(
        request
            .as_object()
            .ok_or_else(|| Error::invalid("the request is not a JSON object"))?,
    );
    let answer = match request.text("call")? {
        "discovery.cacheKey" => {
            let key = build_cache_key(&request.candidate()?)?;
            vec![("key", JsonValue::String(key))]
        }
        "discovery.isFailureCached" => {
            let cached =
                failure_cache::is_cached(request.path("cacheDir")?, &request.candidate()?)?;
            vec![("cached", JsonValue::Bool(cached))]
        }
        "discovery.recordFailure" => record_failure(&request)?,
        "discovery.pruneCache" => {
            let left = prune_cache(
                request.path("cacheDir")?,
                request.count("maxEntries")?,
                request.milliseconds("ttlMs")?,
                SystemTime::now(),
            )?;
            vec![
                ("entryCount", JsonValue::Number(left.entry_count as f64)),
                ("totalBytes", JsonValue::Number(left.total_bytes as f64)),
                ("evictedCount", JsonValue::Number(left.evicted_count as f64)),
            ]
        }
        "discovery.pruneObsolete" => {
            let evicted = prune_obsolete(
                request.path("cacheDir")?,
                request.milliseconds("ttlMs")?,
                SystemTime::now(),
            )?;
            vec![("evictedCount", JsonValue::Number(evicted as f64))]
        }
        "options.seed" => {
            let seed = options::seed(&request.options())?;
            vec![("seed", seed.map_or(JsonValue::Null, JsonValue::Number))]
        }
        "options.resolve" => resolve_options(&request)?,
        "options.rustScorer" => {
            let scorer = RustScorer::resolve(&Value::Undefined, &request.environment()?)?;
            vec![("config", scorer.to_json())]
        }
        other => return Err(Error::invalid(format!("there is no call named '{other}'"))),
    };
    let fields = answer
        .into_iter()
        .map(|(name, value)| (name.to_string(), value));
    Ok(compact(&JsonValue::Object(JsonObject::from_pairs(fields))))
}

fn resolve_options(request: &Request) -> Result<Vec<(&'static str, JsonValue)>, Error> {
    let host = Host {
        cores: request.number("cores")? as u64,
        env: request.environment()?,
        debug: request.optional("debug").is_some_and(JsonValue::is_truthy),
    };
    let draws = request.field("draws", "a list", JsonValue::as_array)?;
    let mut draws = draws.iter().map(JsonValue::as_number);
    let mut ran_out = false;
    let resolved = options::resolve(&request.options(), &host, &mut || {
        let draw = draws.next().flatten();
        ran_out |= draw.is_none();
        draw.unwrap_or(0.0)
    });
    if ran_out {
        return Err(Error::invalid("the request has too few numbers in 'draws'"));
    }
    let resolved = resolved?;
    let warnings = resolved.warnings.into_iter().map(JsonValue::String);
    Ok(vec![
        ("config", resolved.config.to_json()),
        ("warnings", JsonValue::Array(warnings.collect())),
    ])
}

fn record_failure(request: &Request) -> Result<Vec<(&'static str, JsonValue)>, Error> {
    let failure = Failure {
        candidate: request.candidate()?,
        base: request.optional("base").and_then(JsonValue::as_object),
        metadata: request.object("metadata")?,
        discovery_version: request
            .optional("discoveryVersion")
            .and_then(JsonValue::as_str),
        rust_request: request.optional("rustRequest"),
    };
    let Some(entry) = failure_cache::record(request.path("cacheDir")?, &failure, Timestamp::now())?
    else {
        return Ok(vec![("key", JsonValue::Null)]);
    };
    let key = entry.get("key").cloned().unwrap_or(JsonValue::Null);
    let mut answer = vec![("key", key)];
    if request.optional("trace").is_some_and(JsonValue::is_truthy) {
        let lines = prediction_trace::lines(&entry);
        let lines = lines.into_iter().map(JsonValue::String).collect();
        answer.push(("trace", JsonValue::Array(lines)));
    }
    Ok(answer)
}

/// A request, read field by field. A field that is missing or of the wrong kind
/// is an error that names it.
struct Request<'a>(&'a JsonObject);

impl<'a> Request<'a> {
    fn optional(&self, name: &str) -> Option<&'a JsonValue> {
        self.0
            .get(name)
            .filter(|value| !matches!(value, JsonValue::Null))
    }

    fn field<T>(
        &self,
        name: &str,
        kind: &str,
        read: impl Fn(&'a JsonValue) -> Option<T>,
    ) -> Result<T, Error> {
        self.optional(name)
            .and_then(read)
            .ok_or_else(|| Error::invalid(format!("the request needs {kind} named '{name}'")))
    }

    fn object(&self, name: &str) -> Result<&'a JsonObject, Error> {
        self.field(name, "an object", JsonValue::as_object)
    }

    fn text(&self, name: &str) -> Result<&'a str, Error> {
        self.field(name, "text", JsonValue::as_str)
    }

    fn path(&self, name: &str) -> Result<&'a Path, Error> {
        self.text(name).map(Path::new)
    }

    fn number(&self, name: &str) -> Result<f64, Error> {
        self.field(name, "a number of zero or more", |value| {
            value.as_number().filter(|&number| number >= 0.0)
        })
    }

    fn count(&self, name: &str) -> Result<usize, Error> {
        self.number(name).map(|number| number as usize)
    }

    fn milliseconds(&self, name: &str) -> Result<Duration, Error> {
        Duration::try_from_secs_f64(self.number(name)? / 1000.0)
            .map_err(|cause| Error::invalid(format!("'{name}' is not a time span: {cause}")))
    }

    fn options(&self) -> Value {
        self.optional("options")
            .map_or(Value::Undefined, Value::from_json)
    }

    fn environment(&self) -> Result<Environment, Error> {
        let variables = self.object("env")?.iter();
        let variables = variables.map(|(name, value)| {
            let value = value.as_str().ok_or_else(|| {
                Error::invalid(format!("the environment variable '{name}' is not text"))
            })?;
            Ok((name.to_string(), value.to_string()))
        });
        variables.collect()
    }

    fn candidate(&self) -> Result<Candidate<'a>, Error> {
        Ok(Candidate {
            change: self.object("change")?,
            creature: self.object("creature")?,
        })
    }
}
