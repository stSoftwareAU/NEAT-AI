//! The calls that the TypeScript package makes, each a JSON object that names
//! itself under `call`.
//!
//! `src/utils/NeatAiLibrary.ts` is the other side of these. They go when the
//! TypeScript package does (NEAT-AI#4458).

use std::cell::RefCell;
use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, SystemTime};

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};

use crate::Error;
use crate::discovery::cache_entry::Attempt;
use crate::discovery::cache_eviction::{prune_cache, prune_obsolete};
use crate::discovery::cache_key::{Candidate, build_cache_key};
use crate::discovery::candidate_selection::{Proposal, Rules, select};
use crate::discovery::subnetwork_index::{SubnetworkIndex, Wiring, focal_neuron};
use crate::discovery::success_cache::{self, Removal};
use crate::discovery::{failure_cache, prediction_trace};
use crate::js_text::compact;
use crate::options::{self, Environment, Host, RustScorer, Value};
use crate::random::{self, SeededRandom};

mod construction;

thread_local! {
    /// What this JavaScript thread tried so far. Each worker has its own.
    static INDEX: RefCell<SubnetworkIndex> = RefCell::default();
}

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
        // Only packages before Issue #4468 make this call. It goes with version 1 of
        // the contract.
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
        "discovery.recordSuccess" => record_success(&request)?,
        "discovery.listSuccesses" => {
            let entries = success_cache::list(request.path("cacheDir")?)?;
            let entries = entries.into_iter().map(JsonValue::Object).collect();
            vec![("entries", JsonValue::Array(entries))]
        }
        "discovery.successfulRemovals" => {
            let removals = success_cache::successful_removals(request.path("cacheDir")?)?;
            let removals = removals.into_iter().map(removal).collect();
            vec![("removals", JsonValue::Array(removals))]
        }
        "discovery.archiveSuccess" => {
            success_cache::archive(
                request.path("cacheDir")?,
                request.text("changeType")?,
                request.text("key")?,
            )?;
            vec![]
        }
        "discovery.pruneArchive" => {
            let evicted = success_cache::prune_archive(
                request.path("cacheDir")?,
                request.milliseconds("ttlMs")?,
                SystemTime::now(),
            )?;
            vec![("evictedCount", JsonValue::Number(evicted as f64))]
        }
        "discovery.addSynapses" => construction::add_synapses(&request)?,
        "discovery.buildCandidates" => construction::build_candidates(&request)?,
        "discovery.selectCandidates" => select_candidates(&request)?,
        "discovery.pruneSuccesses" => construction::prune(&request)?,
        "discovery.supplementFromCache" => construction::supplement(&request)?,
        "discovery.combineSuccesses" => construction::combine(&request)?,
        "discovery.applyEntry" => construction::apply_entry(&request)?,
        "discovery.isAlreadyApplied" => construction::already_applied(&request)?,
        "discovery.indexedKeys" => {
            let patterns = Wiring::new(request.object("creature")?)?.patterns()?;
            let keys = INDEX.with_borrow_mut(|index| {
                let keys = patterns.iter().flat_map(|pattern| index.look_up(pattern));
                keys.map(JsonValue::String).collect()
            });
            vec![("keys", JsonValue::Array(keys))]
        }
        "discovery.indexCount" => {
            let count = INDEX.with_borrow(SubnetworkIndex::count);
            vec![("count", JsonValue::Number(count as f64))]
        }
        "discovery.clearIndex" => {
            INDEX.take();
            vec![]
        }
        other => return Err(Error::invalid(format!("there is no call named '{other}'"))),
    };
    Ok(compact(&object(answer)))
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
    let failure = request.attempt()?;
    let entry = failure_cache::record(request.path("cacheDir")?, &failure, Timestamp::now())?;
    let mut answer = recorded(request, &failure, entry.as_ref())?;
    if let Some(entry) = entry
        && request.flag("trace")
    {
        let lines = prediction_trace::lines(&entry);
        let lines = lines.into_iter().map(JsonValue::String).collect();
        answer.push(("trace", JsonValue::Array(lines)));
    }
    Ok(answer)
}

fn record_success(request: &Request) -> Result<Vec<(&'static str, JsonValue)>, Error> {
    let success = request.attempt()?;
    let entry = success_cache::record(request.path("cacheDir")?, &success, Timestamp::now())?;
    recorded(request, &success, entry.as_ref())
}

/// Files a new `entry` in the index and answers with its key, or with null when
/// nothing was written. `indexSize` is how many entries the index may hold.
/// Without it there is no index: packages before Issue #4468 kept their own.
fn recorded(
    request: &Request,
    attempt: &Attempt,
    entry: Option<&JsonObject>,
) -> Result<Vec<(&'static str, JsonValue)>, Error> {
    let Some(key) = entry.and_then(|entry| entry.get("key")?.as_str()) else {
        return Ok(vec![("key", JsonValue::Null)]);
    };
    if request.optional("indexSize").is_some()
        && let Some(base) = attempt.base
        && let Some(uuid) = focal_neuron(attempt.candidate.change)
        && let Some(pattern) = Wiring::new(base)?.pattern(uuid)?
    {
        let limit = request.count("indexSize")?;
        INDEX.with_borrow_mut(|index| {
            if index.limit() != limit {
                *index = SubnetworkIndex::new(limit);
            }
            index.insert(&pattern, key);
        });
    }
    Ok(vec![("key", JsonValue::String(key.to_string()))])
}

/// `draws` are the random numbers to use, at least one for each candidate. How
/// many are needed is only known at the end, so the answer says.
fn select_candidates(request: &Request) -> Result<Vec<(&'static str, JsonValue)>, Error> {
    let proposals = request.array("candidates")?.iter().map(|candidate| {
        let fields = candidate.as_object();
        let fields = fields.ok_or_else(|| Error::invalid("a candidate is not an object"))?;
        let candidate = Request(fields);
        Ok(Proposal {
            change: candidate.object("change")?,
            failed_before: candidate.flag("cached"),
        })
    });
    let proposals = proposals.collect::<Result<Vec<_>, Error>>()?;
    let draws = request.array("draws")?.iter().map(|draw| {
        let draw = draw.as_number().filter(|draw| (0.0..1.0).contains(draw));
        draw.ok_or_else(|| Error::invalid("a draw is not a number from 0 up to 1"))
    });
    let draws = draws.collect::<Result<Vec<_>, _>>()?;
    if draws.len() < proposals.len() {
        return Err(Error::invalid(
            "the request needs a draw for each candidate",
        ));
    }

    let successful_removals = match request.optional("successfulRemovals") {
        Some(_) => {
            let neurons = request.array("successfulRemovals")?.iter();
            let neurons = neurons.filter_map(JsonValue::as_str).map(str::to_string);
            Some(neurons.collect::<HashSet<_>>())
        }
        None => None,
    };
    let minimums = Request(request.object("minimums")?);
    let rules = Rules {
        threads: request.count("threadCount")?,
        add_neurons: minimums.count("addNeurons")?,
        add_synapses: minimums.count("addSynapses")?,
        change_squash: minimums.count("changeSquash")?,
        removals: minimums.count("removeLowImpact")?,
        retry_failures: request.flag("retryFailures"),
        successful_removals: successful_removals.as_ref(),
    };

    let mut used = 0;
    let selection = select(&proposals, &rules, &mut || {
        used += 1;
        draws[used - 1]
    })?;
    let places = |list: Vec<usize>| {
        let places = list.into_iter().map(|at| JsonValue::Number(at as f64));
        JsonValue::Array(places.collect())
    };
    let lines = selection.lines.into_iter().map(JsonValue::String);
    Ok(vec![
        ("selected", places(selection.selected)),
        ("skipped", places(selection.skipped)),
        ("lines", JsonValue::Array(lines.collect())),
        ("drawsUsed", JsonValue::Number(used as f64)),
    ])
}

fn removal(removal: Removal) -> JsonValue {
    object([
        ("neuronUuid", JsonValue::String(removal.neuron_uuid)),
        ("scoreDelta", JsonValue::Number(removal.score_delta)),
        ("candidateScore", JsonValue::Number(removal.candidate_score)),
        ("originalScore", JsonValue::Number(removal.original_score)),
        ("timestamp", JsonValue::String(removal.timestamp)),
    ])
}

fn object(fields: impl IntoIterator<Item = (&'static str, JsonValue)>) -> JsonValue {
    let fields = fields.into_iter();
    let fields = fields.map(|(name, value)| (name.to_string(), value));
    JsonValue::Object(JsonObject::from_pairs(fields))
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

    fn array(&self, name: &str) -> Result<&'a [JsonValue], Error> {
        self.field(name, "a list", JsonValue::as_array)
    }

    /// False when the field is missing.
    fn flag(&self, name: &str) -> bool {
        self.optional(name).is_some_and(JsonValue::is_truthy)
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

    /// Random numbers. `draws` are those to use first. After those they follow
    /// from `seed`, or come from the operating system when there is none.
    fn draws(&self) -> impl FnMut() -> f64 {
        let draws = self.optional("draws").and_then(JsonValue::as_array);
        let draws = draws.unwrap_or_default().iter();
        let mut draws = draws.filter_map(JsonValue::as_number);
        let mut seeded = self.seeded(0);
        let mut draw = move || match &mut seeded {
            Some(random) => random.next(),
            None => random::number(),
        };
        move || draws.next().unwrap_or_else(&mut draw)
    }

    /// The random numbers that follow from `seed`, if the caller gives one. Each
    /// `stream` has other numbers.
    fn seeded(&self, stream: u32) -> Option<SeededRandom> {
        let seed = self.optional("seed").and_then(JsonValue::as_number)?;
        Some(SeededRandom::new(seed as u32 ^ stream))
    }

    fn candidate(&self) -> Result<Candidate<'a>, Error> {
        Ok(Candidate {
            change: self.object("change")?,
            creature: self.object("creature")?,
        })
    }

    fn attempt(&self) -> Result<Attempt<'a>, Error> {
        Ok(Attempt {
            candidate: self.candidate()?,
            base: self.optional("base").and_then(JsonValue::as_object),
            metadata: self.object("metadata")?,
            discovery_version: self
                .optional("discoveryVersion")
                .and_then(JsonValue::as_str),
            rust_request: self.optional("rustRequest"),
        })
    }
}
