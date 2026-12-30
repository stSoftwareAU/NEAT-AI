//! The calls that the TypeScript package makes, each a JSON object that names
//! itself under `call`.
//!
//! A message of several lines is that object and, on a line of its own, each
//! creature that belongs to it: first the one under `creature`, then those of
//! `candidates`. JavaScript has a longest text, and all the candidates of a large
//! creature do not fit in one (Issue #4614). A request of several lines gets an
//! answer that has its creatures apart too. A request of one line, as packages
//! before that issue send, gets an answer of one line with the text of each
//! creature inside it.
//!
//! `src/utils/NeatAiLibrary.ts` is the other side of these. They go when the
//! TypeScript package does (NEAT-AI#4458).

use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, SystemTime};

use jiff::Timestamp;
use neat_core::{Creature, JsonObject, JsonValue};

use crate::Error;
use crate::discovery::cache_entry::Attempt;
use crate::discovery::cache_eviction::{prune_cache, prune_obsolete};
use crate::discovery::cache_key::{Candidate, build_cache_key};
use crate::discovery::candidate_selection::{Proposal, Rules, select};
use crate::discovery::log::{Line, Log};
use crate::discovery::subnetwork_index::Wiring;
use crate::discovery::success_cache::{self, Removal};
use crate::discovery::{failure_cache, prediction_trace};
use crate::js_text::compact;
use crate::options::{self, Environment, Host, RustScorer, Value};
use crate::random::{self, SeededRandom};

mod analysis;
mod construction;
mod cycle;
mod focus;
mod index;
mod recording;
mod replay;
mod search;
#[cfg(test)]
mod tests;
mod tuning;

type Answer = Result<Vec<(&'static str, JsonValue)>, Error>;

/// Answers `request` with JSON text.
pub fn answer(request: &str) -> Result<String, Error> {
    let mut lines = request.split('\n');
    let mut request = parse(lines.next().unwrap_or_default())?;
    let creatures = lines.map(parse).collect::<Result<Vec<_>, _>>()?;
    let apart = !creatures.is_empty();
    if apart {
        give_creatures(&mut request, creatures)?;
    }
    let request = Request(
        request
            .as_object()
            .ok_or_else(|| Error::invalid("the request is not a JSON object"))?,
    );
    let answer = match request.text("call")? {
        "discovery.discover" => search::discover(&request)?,
        "discovery.look" => search::look(&request)?,
        "discovery.run" => cycle::run(&request)?,
        "discovery.replay" => replay::replay(&request)?,
        "discovery.addSynapses" => construction::add_synapses(&request)?,
        "discovery.clearIndex" => {
            index::forget(&request)?;
            vec![]
        }
        "discovery.indexCount" => {
            let count = index::of(&request)?.count();
            vec![("count", JsonValue::Number(count as f64))]
        }
        "tuning.start" => tuning::start(&request)?,
        "tuning.tune" => tuning::tune(&request)?,
        "tuning.result" => tuning::result(&request)?,
        "tuning.take" => tuning::take(&request)?,
        "tuning.end" => tuning::end(&request)?,
        // The TypeScript package stopped making the calls below with Issue #4473 or
        // before. Older packages still do, and `tests.rs` keeps them working. They go
        // with version 1 of the contract.
        "discovery.cacheKey" => {
            let key = build_cache_key(&request.candidate()?)?;
            vec![("key", JsonValue::String(key))]
        }
        "discovery.isFailureCached" => {
            let cached =
                failure_cache::is_cached(request.path("cacheDir")?, &request.candidate()?)?;
            vec![("cached", JsonValue::Bool(cached))]
        }
        "discovery.record" => recording::record(&request)?,
        "discovery.stopRecording" => recording::stop(&request)?,
        "discovery.selectFocusNeurons" => focus::select_focus_neurons(&request)?,
        "discovery.analyseNeurons" => analysis::analyse_neurons(&request)?,
        "discovery.analyseSquashes" => analysis::analyse_squashes(&request)?,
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
        "discovery.recordSuccess" => record_success(&request)?,
        "discovery.successfulRemovals" => {
            let removals = success_cache::successful_removals(request.path("cacheDir")?)?;
            let removals = removals.into_iter().map(removal).collect();
            vec![("removals", JsonValue::Array(removals))]
        }
        "discovery.pruneArchive" => {
            let evicted = success_cache::prune_archive(
                request.path("cacheDir")?,
                request.milliseconds("ttlMs")?,
                SystemTime::now(),
            )?;
            vec![("evictedCount", JsonValue::Number(evicted as f64))]
        }
        "discovery.buildCandidates" => construction::build_candidates(&request)?,
        "discovery.selectCandidates" => select_candidates(&request)?,
        "discovery.pruneSuccesses" => construction::prune(&request)?,
        "discovery.applyEntry" => construction::apply_entry(&request)?,
        "discovery.isAlreadyApplied" => construction::already_applied(&request)?,
        "discovery.listSuccesses" => {
            let entries = success_cache::list(request.path("cacheDir")?)?;
            let entries = entries.into_iter().map(JsonValue::Object).collect();
            vec![("entries", JsonValue::Array(entries))]
        }
        "discovery.archiveSuccess" => {
            success_cache::archive(
                request.path("cacheDir")?,
                request.text("changeType")?,
                request.text("key")?,
            )?;
            vec![]
        }
        "discovery.supplementFromCache" => construction::supplement(&request)?,
        "discovery.combineSuccesses" => construction::combine(&request)?,
        "discovery.indexedKeys" => {
            let patterns = Wiring::new(request.object("creature")?)?.patterns()?;
            let keys = index::of(&request)?.look_up(&patterns).into_iter();
            vec![(
                "keys",
                JsonValue::Array(keys.map(JsonValue::String).collect()),
            )]
        }
        other => return Err(Error::invalid(format!("there is no call named '{other}'"))),
    };
    let mut answer = object(answer);
    let creatures = if apart {
        take_creatures(&mut answer)
    } else {
        Vec::new()
    };
    let mut text = compact(&answer);
    for creature in creatures {
        text.push('\n');
        text.push_str(&creature);
    }
    Ok(text)
}

fn parse(line: &str) -> Result<JsonValue, Error> {
    JsonValue::parse(line)
        .map_err(|cause| Error::invalid(format!("the request is not JSON: {cause}")))
}

/// Shows `see` what can have a creature in `message`: the message itself, then
/// each of its candidates, then each improvement of its outcome.
fn each_owner(message: &mut JsonValue, mut see: impl FnMut(&mut JsonObject)) {
    let JsonValue::Object(message) = message else {
        return;
    };
    see(message);
    each_in(message.get_mut("candidates"), &mut see);
    if let Some(JsonValue::Object(outcome)) = message.get_mut("outcome") {
        for name in [
            "improvement",
            "additionalImprovements",
            "verifiedImprovement",
        ] {
            each_in(outcome.get_mut(name), &mut see);
        }
    }
}

/// Shows `see` the object `value`, or each object in the list `value`.
fn each_in(value: Option<&mut JsonValue>, see: &mut impl FnMut(&mut JsonObject)) {
    match value {
        Some(JsonValue::Object(object)) => see(object),
        Some(JsonValue::Array(items)) => {
            for item in items {
                each_in(Some(item), see);
            }
        }
        _ => {}
    }
}

/// Puts the creatures that came on lines of their own where a request of one
/// line has them.
fn give_creatures(request: &mut JsonValue, creatures: Vec<JsonValue>) -> Result<(), Error> {
    let given = creatures.len();
    let mut creatures = creatures.into_iter();
    let mut needed = 0;
    each_owner(request, |owner| {
        needed += 1;
        if let Some(creature) = creatures.next() {
            owner.insert("creature", creature);
        }
    });
    if given == needed {
        Ok(())
    } else {
        Err(Error::invalid(format!(
            "the request has {given} creatures on lines of their own and needs {needed}"
        )))
    }
}

/// Takes each creature out of an answer, as text.
fn take_creatures(answer: &mut JsonValue) -> Vec<String> {
    let mut creatures = Vec::new();
    each_owner(answer, |owner| match owner.remove("creature") {
        Some(JsonValue::String(creature)) => creatures.push(creature),
        Some(creature) => creatures.push(compact(&creature)),
        None => {}
    });
    creatures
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

fn record_failure(request: &Request) -> Answer {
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

fn record_success(request: &Request) -> Answer {
    let success = request.attempt()?;
    let entry = success_cache::record(request.path("cacheDir")?, &success, Timestamp::now())?;
    recorded(request, &success, entry.as_ref())
}

/// Files a new `entry` in the index and answers with its key, or with null when
/// nothing was written. `indexSize` is how many entries the index may hold.
/// Without it there is no index: packages before Issue #4468 kept their own.
fn recorded(request: &Request, attempt: &Attempt, entry: Option<&JsonObject>) -> Answer {
    let Some(key) = entry.and_then(|entry| entry.get("key")?.as_str()) else {
        return Ok(vec![("key", JsonValue::Null)]);
    };
    if request.optional("indexSize").is_some()
        && let Some(base) = attempt.base
        && let Some(entry) = entry
    {
        let limit = request.count("indexSize")?;
        index::of(request)?.file(limit, base, attempt.candidate.change, entry)?;
    }
    Ok(vec![("key", JsonValue::String(key.to_string()))])
}

/// `draws` are the random numbers to use, at least one for each candidate. How
/// many are needed is only known at the end, so the answer says.
fn select_candidates(request: &Request) -> Answer {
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
    JsonValue::Object(self::fields(fields))
}

fn fields(fields: impl IntoIterator<Item = (&'static str, JsonValue)>) -> JsonObject {
    let fields = fields.into_iter();
    JsonObject::from_pairs(fields.map(|(name, value)| (name.to_string(), value)))
}

fn lines(log: Log) -> JsonValue {
    let lines = log.lines.into_iter().map(|Line { level, text }| {
        object([
            ("level", JsonValue::String(level.as_str().to_string())),
            ("text", JsonValue::String(text)),
        ])
    });
    JsonValue::Array(lines.collect())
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

    /// When to stop, in milliseconds since 1970. Never, unless the request says.
    fn deadline(&self) -> Result<f64, Error> {
        match self.optional("deadline") {
            Some(_) => self.number("deadline"),
            None => Ok(f64::INFINITY),
        }
    }

    fn creature(&self) -> Result<Creature, Error> {
        self.creature_at("creature")
    }

    fn creature_at(&self, name: &str) -> Result<Creature, Error> {
        let file = JsonValue::Object(self.object(name)?.clone());
        Creature::from_json(&file.to_string())
            .map_err(|cause| Error::invalid(format!("the creature cannot be read: {cause}")))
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
        Some(SeededRandom::new(self.seed()? ^ stream))
    }

    fn seed(&self) -> Option<u32> {
        let seed = self.optional("seed").and_then(JsonValue::as_number)?;
        Some(seed as u32)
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

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = r#"{"input":1,"output":1,"neurons":[{"type":"hidden","uuid":"a","squash":"IDENTITY","bias":0.5},{"type":"hidden","uuid":"b","squash":"IDENTITY","bias":0.25},{"type":"output","uuid":"output-0","squash":"IDENTITY","bias":0}],"synapses":[{"fromUUID":"input-0","toUUID":"a","weight":0.5},{"fromUUID":"input-0","toUUID":"b","weight":0.25},{"fromUUID":"input-0","toUUID":"output-0","weight":1},{"fromUUID":"a","toUUID":"output-0","weight":0.5},{"fromUUID":"b","toUUID":"output-0","weight":0.25}]}"#;
    const REMOVALS: &str = r#""discovery":{"ID":"test","removalCandidates":[{"neuronUuid":"a","impact":0.1},{"neuronUuid":"b","impact":0.2}]},"singlesOnly":true,"seed":1"#;

    /// The answer, and the text of the creature of each candidate in it.
    fn creatures_inside(answer: &str) -> (JsonValue, Vec<String>) {
        let mut answer = parse(answer).expect("an answer of one line");
        let creatures = take_creatures(&mut answer);
        (answer, creatures)
    }

    #[test]
    fn creatures_on_lines_of_their_own_are_answered_so_too() {
        let call = r#""call":"discovery.buildCandidates""#;
        let one_line = answer(&format!(r#"{{{call},"creature":{BASE},{REMOVALS}}}"#));
        let (rest, creatures) = creatures_inside(&one_line.expect("an answer"));
        assert_eq!(creatures.len(), 2);

        let several = answer(&format!("{{{call},{REMOVALS}}}\n{BASE}")).expect("an answer");
        let mut lines = several.split('\n');
        assert_eq!(lines.next(), Some(compact(&rest).as_str()));
        assert_eq!(lines.collect::<Vec<_>>(), creatures);

        // They can be handed back in the same way, to be combined.
        let call = r#""call":"discovery.combineSuccesses","discoveryID":"test","seed":1"#;
        let changes = rest.as_object().and_then(|rest| rest.get("candidates"));
        let changes = changes.expect("candidates");
        let several = [
            format!(r#"{{{call},"candidates":{changes}}}"#),
            BASE.to_string(),
        ];
        let several = [several.as_slice(), &creatures].concat().join("\n");
        let combined = answer(&several).expect("an answer");
        assert_eq!(combined.split('\n').count(), 2, "{combined}");
    }

    #[test]
    fn the_creatures_of_all_improvements_are_apart() {
        let improvement = |at| format!(r#"{{"score":{at},"creature":{{"input":{at}}}}}"#);
        let [best, second, third] = [1, 2, 3].map(improvement);
        let answer = format!(
            r#"{{"outcome":{{"improvement":{best},"additionalImprovements":[{second},{third}]}}}}"#
        );
        let (rest, creatures) = creatures_inside(&answer);
        assert_eq!(
            creatures,
            [r#"{"input":1}"#, r#"{"input":2}"#, r#"{"input":3}"#]
        );
        assert_eq!(
            compact(&rest),
            r#"{"outcome":{"improvement":{"score":1},"additionalImprovements":[{"score":2},{"score":3}]}}"#
        );
    }

    #[test]
    fn a_creature_too_few_or_too_many_is_refused() {
        let request = r#"{"call":"discovery.combineSuccesses","discoveryID":"test","candidates":[{"change":{}}]}"#;
        for (creatures, given) in [("{}", 1), ("{}\n{}\n{}", 3)] {
            let refused = answer(&format!("{request}\n{creatures}"));
            let expected =
                format!("the request has {given} creatures on lines of their own and needs 2");
            assert_eq!(refused.expect_err("refused").to_string(), expected);
        }
    }
}
