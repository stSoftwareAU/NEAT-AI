//! The calls that older packages make and the TypeScript package makes no more,
//! from request to answer. The rules behind them have tests of their own.

use std::fmt::Display;
use std::fs;
use std::path::{Path, PathBuf};

use neat_core::{JsonObject, JsonValue};
use serde_json::{Value, json};
use tempfile::TempDir;

use super::{answer, compact, give_creatures, parse, take_creatures};
use crate::Error;

const FOLDER: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/discovery");
/// An entry that was cut short.
const DAMAGED: &str = "{\"wireSchemaVersion\": 2";

/// What the TypeScript that the Rust replaced was asked, and what it answered.
fn recorded(folder: &str) -> Value {
    let text = fs::read_to_string(format!("{FOLDER}/{folder}/cases.json"));
    serde_json::from_str(&text.expect("the recorded cases")).expect("JSON")
}

fn list(value: &Value) -> &[Value] {
    value.as_array().expect("a list")
}

fn text(value: &Value) -> &str {
    value.as_str().expect("a text")
}

/// `request` with the fields of `more`.
fn with(mut request: Value, more: Value) -> Value {
    let Value::Object(more) = more else {
        panic!("no fields");
    };
    request.as_object_mut().expect("fields").extend(more);
    request
}

fn try_call(name: &str, request: impl Display) -> Result<Value, Error> {
    let request = JsonValue::parse(&request.to_string()).expect("JSON");
    let mut request = request.as_object().expect("fields").clone();
    let name = JsonValue::String(format!("discovery.{name}"));
    request.insert("call", name);
    let answer = answer(&JsonValue::Object(request).to_string())?;
    Ok(serde_json::from_str(&answer).expect("JSON"))
}

fn call(name: &str, request: impl Display) -> Value {
    try_call(name, request).unwrap_or_else(|error| panic!("{name}: {error}"))
}

/// Checks that the call fails because of the file or folder at `path`.
fn assert_stops(name: &str, request: impl Display, path: &Path) {
    match try_call(name, request) {
        Err(Error::File { path: named, .. }) => assert_eq!(named, path, "{name}"),
        other => panic!("{name}: expected an error, got {other:?}"),
    }
}

fn folder() -> TempDir {
    TempDir::new().expect("a folder")
}

fn put(folder: &Path, path: &str, contents: &str) {
    let path = folder.join(path);
    fs::create_dir_all(path.parent().expect("a folder")).expect("made");
    fs::write(path, contents).expect("written");
}

fn put_all(folder: &Path, files: &Value) {
    for file in list(files) {
        put(folder, text(&file[0]), text(&file[1]));
    }
}

/// An entry without its time, which is another in every run.
fn timeless(entry: &str) -> Vec<&str> {
    let lines = entry.lines();
    lines
        .filter(|line| !line.contains("\"timestamp\": "))
        .collect()
}

/// The recorded attempts at a change. Their fields keep their order, because the
/// name of an entry follows from it.
struct Attempts(JsonValue);

impl Attempts {
    fn read() -> Self {
        let text = fs::read_to_string(format!("{FOLDER}/failure-cache/cases.json"));
        Self(JsonValue::parse(&text.expect("the recorded cases")).expect("JSON"))
    }

    fn find(&self, name: &str) -> &JsonObject {
        let entries = self.0.as_object().and_then(|cases| cases.get("entries"));
        let mut entries = entries
            .and_then(JsonValue::as_array)
            .expect("a list")
            .iter();
        let entry = entries.find_map(|entry| {
            let entry = entry.as_object()?;
            (entry.get("name")?.as_str()? == name).then_some(entry)
        });
        entry.expect("a case of the failure cache")
    }

    /// The attempt called `name`, as the request of a call.
    fn request(&self, name: &str, cache: &Path) -> JsonObject {
        let mut request = self.find(name).clone();
        for answer in ["name", "key", "path", "cached", "entry", "trace"] {
            request.remove(answer);
        }
        let cache = JsonValue::String(cache.display().to_string());
        request.insert("cacheDir", cache);
        request
    }

    fn call(&self, call: &str, name: &str, cache: &Path) -> Value {
        self::call(call, JsonValue::Object(self.request(name, cache)))
    }
}

fn selection(candidates: Vec<Value>, draws: Vec<f64>) -> Value {
    json!({
        "threadCount": 2,
        "minimums": {"addNeurons": 1, "addSynapses": 1, "changeSquash": 1, "removeLowImpact": 1},
        "candidates": candidates,
        "draws": draws,
    })
}

#[test]
fn candidate_construction_application_parity() {
    let cases = recorded("candidate-construction");
    assert!(list(&cases).len() > 90);
    let mut skipped = 0;
    for case in list(&cases) {
        let cache = folder();
        for (path, entry) in case["files"].as_object().into_iter().flatten() {
            put(cache.path(), path, &entry.to_string());
        }
        let name = text(&case["call"]).trim_start_matches("discovery.");
        let caches = json!({ "successCacheDir": cache.path(), "cacheDir": cache.path() });
        let mut answer = call(name, with(case["request"].clone(), caches));
        // Creatures are answered as the text of their files.
        let read = |creature: &mut Value| {
            if let Some(file) = creature.as_str() {
                *creature = serde_json::from_str(file).expect("a creature");
            }
        };
        if let Some(creature) = answer.get_mut("creature") {
            read(creature);
        }
        if let Some(Value::Array(candidates)) = answer.get_mut("candidates") {
            candidates
                .iter_mut()
                .for_each(|made| read(&mut made["creature"]));
        }
        if let Some(Value::Array(lines)) = answer.get_mut("lines") {
            lines.retain(|line| line["level"] != "debug");
        }
        assert_eq!(answer, case["answer"], "{}", case["name"]);

        // The candidates that were made can be chosen from.
        if name == "buildCandidates" {
            let made = list(&answer["candidates"]).to_vec();
            let draws = (0..made.len())
                .map(|at| (at as f64 * 0.618) % 1.0)
                .collect();
            let chosen = call("selectCandidates", selection(made.clone(), draws));
            let [some, others] = ["selected", "skipped"].map(|name| list(&chosen[name]).len());
            assert_eq!(some + others, made.len(), "{}", case["name"]);
            skipped += others;
        }
    }
    assert!(skipped > 0);
}

#[test]
fn candidate_filter_recorded_draw_parity() {
    let cases = recorded("candidate-selection");
    assert!(list(&cases).len() > 80);
    for case in list(&cases) {
        let mut request = case.clone();
        for candidate in request["candidates"].as_array_mut().expect("candidates") {
            // JSON has no NaN and no infinity, so those are missing or null.
            let expected = &mut candidate["change"]["expectedErrorReduction"];
            if !expected.is_number() {
                *expected = Value::Null;
            }
        }
        let used = list(&case["draws"]).len();
        let draws = request["draws"].as_array_mut().expect("draws");
        draws.resize(list(&case["candidates"]).len().max(used), json!(0.5));
        let answer = call("selectCandidates", request);
        let expected = json!({
            "selected": case["selected"],
            "skipped": case["skipped"],
            "lines": case["lines"],
            "drawsUsed": used,
        });
        assert_eq!(answer, expected, "{}", case["name"]);
    }
}

#[test]
fn failure_cache_disk_compatibility() {
    let attempts = Attempts::read();
    for case in list(&recorded("failure-cache")["entries"]) {
        let name = text(&case["name"]);
        let folder = folder();
        let [old, new] = ["typescript", "rust"].map(|name| folder.path().join(name));
        let key = attempts.call("cacheKey", name, &old);
        assert_eq!(key["key"], case["key"], "{name}");

        // An entry that TypeScript wrote is found, and the same one is written.
        let is_cached = |cache| attempts.call("isFailureCached", name, cache)["cached"].clone();
        assert_eq!(is_cached(&old), false, "{name}");
        let path = text(&case["path"]);
        if let Some(entry) = case["entry"].as_str() {
            put(&old, path, entry);
        }
        assert_eq!(is_cached(&old), case["cached"], "{name}");
        attempts.call("recordFailure", name, &new);
        assert_eq!(is_cached(&new), case["cached"], "{name}");
        if let Some(entry) = case["entry"].as_str() {
            let written = fs::read_to_string(new.join(path)).expect("an entry");
            assert_eq!(timeless(&written), timeless(entry), "{name}");
        }
    }
}

#[test]
fn failure_cache_io_errors() {
    let cases = recorded("failure-cache");
    let mut cases = list(&cases["entries"]).iter();
    let case = cases.find(|case| case["entry"].is_string());
    let case = case.expect("an entry");
    let request = |cache: &Path| {
        let request = Attempts::read().request(text(&case["name"]), cache);
        JsonValue::Object(request)
    };
    let folder = folder();
    let file = folder.path().join(text(&case["path"]));
    put(folder.path(), text(&case["path"]), DAMAGED);
    assert_stops("isFailureCached", request(folder.path()), &file);
    // A file where the folder should be.
    for name in ["isFailureCached", "recordFailure"] {
        let answer = try_call(name, request(&file));
        assert!(matches!(answer, Err(Error::File { .. })), "{name}");
    }
}

/// The recorded cache of successes, and beside it the archive.
fn success_cache(folder: &Path, recorded: &Value) -> PathBuf {
    let cache = folder.join("success");
    for case in list(&recorded["entries"]) {
        put(&cache, text(&case["path"]), text(&case["entry"]));
    }
    put_all(&cache, &recorded["folder"]);
    put_all(&folder.join("obsolete"), &recorded["obsolete"]);
    cache
}

#[test]
fn success_cache_index_compatibility() {
    let attempts = Attempts::read();
    let index = json!({ "index": "success_cache_index_compatibility" });
    let mut count = 0;
    for case in list(&recorded("success-cache")["entries"]) {
        let name = text(&case["name"]);
        let folder = folder();
        let mut request = attempts.request(name, folder.path());
        request.remove("discoveryVersion");
        let owner = JsonValue::String(text(&index["index"]).to_string());
        request.insert("index", owner);
        request.insert("indexSize", JsonValue::Number(100.0));
        let written = call("recordSuccess", JsonValue::Object(request));
        let entry = fs::read_to_string(folder.path().join(text(&case["path"])));
        let entry = entry.expect("an entry");
        assert_eq!(timeless(&entry), timeless(text(&case["entry"])), "{name}");

        // A creature like the one that the change helped finds it.
        let indexed = case["indexed"].as_u64().expect("a number");
        count += indexed;
        let held = call("indexCount", &index);
        assert_eq!(held, json!({ "count": count }), "{name}");
        if indexed > 0 {
            let base = attempts.find(name).get("base").expect("a base");
            let base: Value = serde_json::from_str(&base.to_string()).expect("JSON");
            let request = with(json!({ "creature": base }), index.clone());
            let found = call("indexedKeys", request);
            // A constant has no pattern of its own to be found by.
            let is_constant = name == "add-neurons-into-constant";
            let is_found = list(&found["keys"]).contains(&written["key"]);
            assert_eq!(is_found, !is_constant, "{name}");
        }
    }
    call("clearIndex", &index);
    assert_eq!(call("indexCount", &index), json!({ "count": 0 }));
}

#[test]
fn successes_are_listed_and_archived() {
    let cases = recorded("success-cache");
    let folder = folder();
    let cache = success_cache(folder.path(), &cases);
    let here = json!({ "cacheDir": cache });

    let sorted = |values: Vec<&Value>, by: &str| {
        let texts = values.into_iter().map(|value| match value.get(by) {
            Some(name) => (name.to_string(), value.to_string()),
            None => (value.to_string(), String::new()),
        });
        let mut texts: Vec<_> = texts.collect();
        texts.sort();
        texts
    };
    let keys = |answer: &Value| {
        let mut keys: Vec<_> = list(&answer["entries"])
            .iter()
            .map(|e| e["key"].clone())
            .collect();
        keys.sort_by_key(Value::to_string);
        keys
    };
    let listed = keys(&call("listSuccesses", here.clone()));
    let mut expected = list(&cases["listed"]).to_vec();
    expected.sort_by_key(Value::to_string);
    assert_eq!(listed, expected);

    let removals = call("successfulRemovals", here.clone());
    assert_eq!(
        sorted(list(&removals["removals"]).iter().collect(), "neuronUuid"),
        sorted(list(&cases["removals"]).iter().collect(), "neuronUuid")
    );

    for key in list(&cases["moved"]) {
        let entry = json!({ "changeType": "remove-low-impact", "key": key });
        call("archiveSuccess", with(here.clone(), entry));
    }
    for file in list(&cases["archived"]) {
        let archived = folder.path().join("obsolete").join(text(&file[0]));
        assert_eq!(
            fs::read_to_string(archived).expect("archived"),
            text(&file[1])
        );
    }
    let left = keys(&call("listSuccesses", here)).len();
    assert_eq!(left, listed.len() - list(&cases["archived"]).len());
}

#[test]
fn success_cache_atomic_replacement_errors() {
    let cases = recorded("success-cache");
    let mut entries = list(&cases["entries"]).iter();
    let case = entries.find(|case| case["name"] == "remove-neuron");
    let path = text(&case.expect("a case")["path"]);
    let folder = folder();
    let cache = folder.path().join("success");
    let file = cache.join(path);
    let here = json!({ "cacheDir": cache });
    let mut request = Attempts::read().request("remove-neuron", &cache);
    let record = JsonValue::Object(request.clone());

    // A damaged entry is an error that names it, and stays as it is.
    put(&cache, path, DAMAGED);
    assert_stops("recordSuccess", &record, &file);
    assert_stops("listSuccesses", &here, &file);
    assert_eq!(fs::read_to_string(&file).expect("the entry"), DAMAGED);

    // A better success takes the place of one that can be read.
    fs::remove_file(&file).expect("removed");
    call("recordSuccess", &record);
    let better = JsonValue::parse(r#"{"scoreDelta":9,"candidateScore":9}"#);
    request.insert("metadata", better.expect("JSON"));
    call("recordSuccess", JsonValue::Object(request));
    let entries = call("listSuccesses", &here);
    let deltas = list(&entries["entries"]).iter();
    let deltas: Vec<_> = deltas.map(|entry| &entry["scoreDelta"]).collect();
    assert_eq!(deltas, [&json!(9)]);
}

/// Without a seed the numbers come from the operating system.
#[test]
fn a_seed_gives_new_neurons_the_same_names_each_time() {
    let new_neurons = |seed: Value| {
        let request = json!({
            "creature": {
                "input": 2,
                "output": 1,
                "neurons": [{"type": "output", "uuid": "output-0", "squash": "TANH", "bias": 0.1}],
                "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": 0.5}],
            },
            "discovery": {
                "ID": "seeded",
                "addHelpfulNeurons": [{
                    "fromNeuronUuid": "input-1",
                    "toNeuronUuid": "output-0",
                    "squash": "TANH",
                    "bias": 0.2,
                    "incomingWeight": 0.3,
                    "outgoingWeight": 0.4,
                    "expectedCreatureScoreGain": 0.1,
                }],
            },
        });
        let made = call("buildCandidates", with(request, seed));
        let file = text(&made["candidates"][0]["creature"]);
        let creature: Value = serde_json::from_str(file).expect("a creature");
        let neurons = list(&creature["neurons"]).iter();
        let mut hidden = neurons.filter(|neuron| neuron["type"] == "hidden");
        hidden.next().expect("a new neuron")["uuid"].clone()
    };
    let first = new_neurons(json!({ "seed": 7 }));
    assert_eq!(new_neurons(json!({ "seed": 7 })), first);
    assert_ne!(new_neurons(json!({ "seed": 8 })), first);
    assert_ne!(new_neurons(json!({})), new_neurons(json!({})));
}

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
fn an_answer_without_a_creature_has_no_line_for_one() {
    let call = r#"{"call":"discovery.addSynapses","discoveryID":"test","seed":1,"synapses":[]"#;
    let apart = answer(&format!("{call}}}\n{BASE}")).expect("an answer");
    assert_eq!(apart.split('\n').count(), 1, "{apart}");
    // A package that sent one line is told so in the answer itself.
    let inside = answer(&format!(r#"{call},"creature":{BASE}}}"#)).expect("an answer");
    let inside = parse(&inside).expect("an answer of one line");
    let creature = inside.as_object().and_then(|answer| answer.get("creature"));
    assert_eq!(creature, Some(&JsonValue::Null));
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
fn a_request_without_a_creature_of_its_own_gets_none_of_the_lines() {
    let request = r#"{"creature":null,"candidates":[{"place":1},{"place":2}]}"#;
    let mut request = parse(request).expect("JSON");
    let creatures = ["1", "2"].map(|creature| parse(creature).expect("JSON"));
    give_creatures(&mut request, creatures.to_vec()).expect("one each");
    assert_eq!(
        compact(&request),
        r#"{"creature":null,"candidates":[{"place":1,"creature":1},{"place":2,"creature":2}]}"#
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

#[test]
fn the_settings_still_have_a_list_of_ranges_and_can_be_options_again() {
    let request = |options: &Value| {
        json!({"call": "options.resolve", "options": options, "cores": 2, "env": {},
            "draws": [0.5, 0.5]})
        .to_string()
    };
    let settings = answer(&request(&json!({}))).expect("the settings");
    let settings: Value = serde_json::from_str(&settings).expect("JSON");
    assert_eq!(settings["config"]["outputRanges"], json!([]));

    let ranges = |ranges: Value| {
        with(
            json!({"populationSize": 9}),
            json!({"outputRanges": ranges}),
        )
    };
    // The last two are how earlier packages send an option that isn't given.
    for none in [json!([]), json!(null), json!({ "$js": "undefined" })] {
        let again = answer(&request(&ranges(none))).expect("the same settings");
        assert!(again.contains(r#""populationSize":9"#), "{again}");
    }
    let refused = answer(&request(&ranges(json!([{"min": 0, "max": 1}])))).expect_err("gone");
    assert!(refused.to_string().contains("outputRanges: "), "{refused}");
}
