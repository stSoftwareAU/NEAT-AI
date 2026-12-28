//! The failure cache against what the TypeScript version wrote: the same names,
//! the same bytes, the same log lines and the same files evicted.
//!
//! See `test/fixtures/discovery/failure-cache/README.md` for how the cases were
//! recorded.

use std::fs::{self, File};
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, SystemTime};

use jiff::Timestamp;
use neat_ai::Error;
use neat_ai::discovery::cache_eviction::{CacheStatistics, prune_cache, prune_obsolete};
use neat_ai::discovery::cache_key::{Candidate, build_cache_key, cache_file_path};
use neat_ai::discovery::failure_cache::{Failure, is_cached, record};
use neat_ai::discovery::prediction_trace;
use neat_ai::discovery::weight_exponent::weight_exponent;
use neat_core::{JsonObject, JsonValue};
use tempfile::TempDir;

static CASES: LazyLock<JsonValue> = LazyLock::new(|| {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/fixtures/discovery/failure-cache/cases.json"
    );
    let text = fs::read_to_string(path).expect("the recorded cases are in the repository");
    JsonValue::parse(&text).expect("the recorded cases are JSON")
});

fn list(name: &str) -> &'static [JsonValue] {
    let list = CASES.as_object().and_then(|cases| cases.get(name));
    let list = list.and_then(JsonValue::as_array).unwrap_or_default();
    assert!(!list.is_empty(), "there are no recorded {name}");
    list
}

fn fields(value: &JsonValue) -> &JsonObject {
    value.as_object().expect("an object")
}

fn text<'a>(case: &'a JsonObject, name: &str) -> &'a str {
    let value = case.get(name).and_then(JsonValue::as_str);
    value.unwrap_or_else(|| panic!("no text named {name}"))
}

fn number(value: Option<&JsonValue>) -> f64 {
    value.and_then(JsonValue::as_number).expect("a number")
}

fn given<'a>(case: &'a JsonObject, name: &str) -> Option<&'a JsonValue> {
    case.get(name)
        .filter(|value| !matches!(value, JsonValue::Null))
}

fn candidate(case: &JsonObject) -> Candidate<'_> {
    Candidate {
        change: fields(case.get("change").expect("a change")),
        creature: fields(case.get("creature").expect("a creature")),
    }
}

#[test]
fn every_kind_of_change_is_filed_under_the_same_name() {
    for case in list("entries").iter().map(fields) {
        let candidate = candidate(case);
        let name = text(case, "name");
        let key = build_cache_key(&candidate).expect(name);
        assert_eq!(key, text(case, "key"), "{name}");
        let path = cache_file_path(Path::new("cache"), &candidate).expect(name);
        assert_eq!(path, Path::new("cache").join(text(case, "path")), "{name}");
    }
}

/// The name of `change` when it makes a creature with these neurons, given as
/// name, squash and bias, and a synapse of `weight` into the first.
fn name_of(change: &str, neurons: &[(&str, &str, f64)], weight: f64) -> Result<String, Error> {
    let first = neurons[0].0;
    let neurons: Vec<_> = neurons
        .iter()
        .map(|(uuid, squash, bias)| {
            let kind = uuid.split('-').next().expect("a kind");
            format!(r#"{{"type":"{kind}","uuid":"{uuid}","squash":"{squash}","bias":{bias}}}"#)
        })
        .collect();
    let creature = format!(
        r#"{{"neurons":[{}],"synapses":[{{"fromUUID":"input-0","toUUID":"{first}","weight":{weight}}}]}}"#,
        neurons.join(",")
    );
    let change = JsonValue::parse(change).expect("a change");
    let creature = JsonValue::parse(&creature).expect("a creature");
    let (change, creature) = (fields(&change), fields(&creature));
    build_cache_key(&Candidate { change, creature })
}

#[test]
fn a_name_tells_structures_apart_but_not_small_changes_in_weight() {
    let output = ("output-0", "IDENTITY", 0.1);
    let hidden = ("hidden-a", "TANH", 0.5);
    let other = ("hidden-b", "RELU", 0.3);
    // The kinds that name one neuron fall back to the structure without it.
    for kind in ["add-synapses", "remove-low-impact", "remove-neuron"] {
        let change = format!(r#"{{"type":"{kind}","description":"the same"}}"#);
        let name = |neurons: &[_], weight| name_of(&change, neurons, weight).expect("a name");
        let first = name(&[hidden, output], 0.123);
        assert_eq!(name(&[hidden, output], -0.234), first, "within ten times");
        assert_ne!(name(&[hidden, output], 0.001), first, "a smaller weight");
        assert_ne!(name(&[hidden, output], 10.0), first, "a larger weight");
        let biased = ("hidden-a", "TANH", 50.0);
        assert_ne!(name(&[biased, output], 0.123), first, "another bias");
        let squashed = ("output-0", "TANH", 0.1);
        assert_ne!(name(&[hidden, squashed], 0.123), first, "another output");
        assert_ne!(name(&[other, output], 0.123), first, "another neuron");
        assert_ne!(name(&[hidden, other, output], 0.123), first, "one more");
    }
    let change = |kind| format!(r#"{{"type":"{kind}"}}"#);
    let names = ["add-synapses", "add-neurons", "change-squash"]
        .map(|kind| name_of(&change(kind), &[output], 1.0).expect("a name"));
    assert!(names[0] != names[1] && names[1] != names[2] && names[0] != names[2]);
}

#[test]
fn a_coordinated_change_is_told_apart_by_the_order_of_its_steps() {
    let remove = r#"{"type":"removeSynapse","fromNeuronUuid":"a","toNeuronUuid":"b"}"#;
    let add = |weight| {
        format!(
            r#"{{"type":"addSynapse","fromNeuronUuid":"a","toNeuronUuid":"b","weight":{weight}}}"#
        )
    };
    let name = |steps: [&str; 2]| {
        let change = format!(
            r#"{{"type":"coordinated-structural","coordinatedStructuralCandidate":{{"operations":[{}]}}}}"#,
            steps.join(",")
        );
        name_of(&change, &[("output-0", "IDENTITY", 0.0)], 1.0).expect("a name")
    };
    let first = name([remove, &add(0.0745)]);
    assert_eq!(name([remove, &add(0.0999)]), first);
    assert_ne!(name([remove, &add(0.1001)]), first);
    assert_ne!(name([&add(0.0745), remove]), first);
}

#[test]
fn a_removed_synapse_that_is_not_named_is_an_error() {
    let change = r#"{"type":"remove-synapse"}"#;
    let error = name_of(change, &[("output-0", "IDENTITY", 0.0)], 1.0).expect_err("no synapse");
    assert!(matches!(error, Error::Invalid(_)), "{error:?}");
    assert!(error.to_string().contains("synapseDetails"), "{error}");
}

/// Twenty hidden neurons, and a synapse from `input` to a neuron.
fn new_synapse(input: usize) -> String {
    let neurons: Vec<_> = (0..20)
        .map(|i| format!(r#"{{"type":"hidden","uuid":"hidden-{i}","squash":"TANH","bias":1}}"#))
        .collect();
    format!(
        r#"{{"neurons":[{}],"synapses":[{{"fromUUID":"input-{input}","toUUID":"hidden-{input}","weight":1}}]}}"#,
        neurons.join(",")
    )
}

/// The start of a long name says as much about one change as about the next
/// (Issue #4518).
#[test]
fn different_changes_to_a_large_creature_have_different_names() {
    for kind in ["add-synapses", "change-squash", "cache-informed-removal"] {
        let change = JsonValue::parse(&format!(r#"{{"type":"{kind}"}}"#)).expect("a change");
        let name = |input| {
            let creature = JsonValue::parse(&new_synapse(input)).expect("a creature");
            let (change, creature) = (fields(&change), fields(&creature));
            build_cache_key(&Candidate { change, creature }).expect("a name")
        };
        let names = [name(1), name(7), name(19)];
        assert_eq!(names[0], name(1), "the same change has the same name");
        for (i, name) in names.iter().enumerate() {
            assert!(name.len() <= 200, "{name}");
            assert!(name.starts_with(&format!("v2_{kind}_n_hidden-0_TANH_e0_")));
            assert!(!names[..i].contains(name), "{name}");
        }
    }
}

#[test]
fn every_entry_has_the_same_bytes_and_is_found_again() {
    let now: Timestamp = text(fields(&CASES), "now").parse().expect("a time");
    for case in list("entries").iter().map(fields) {
        let name = text(case, "name");
        let folder = TempDir::new().expect("a folder");
        let failure = Failure {
            candidate: candidate(case),
            base: given(case, "base").map(fields),
            metadata: fields(case.get("metadata").expect("metadata")),
            discovery_version: given(case, "discoveryVersion").and_then(JsonValue::as_str),
            rust_request: given(case, "rustRequest"),
        };
        assert!(!is_cached(folder.path(), &failure.candidate).expect(name));

        let entry = record(folder.path(), &failure, now).expect(name);
        let path = folder.path().join(text(case, "path"));
        let expected = given(case, "entry").and_then(JsonValue::as_str);
        assert_eq!(
            fs::read_to_string(&path).ok().as_deref(),
            expected,
            "{name}"
        );
        let found = is_cached(folder.path(), &failure.candidate).expect(name);
        assert_eq!(Some(&JsonValue::Bool(found)), case.get("cached"), "{name}");

        let trace = entry.as_ref().map(prediction_trace::lines);
        let trace = trace.unwrap_or_default();
        let trace: Vec<_> = trace.into_iter().map(JsonValue::String).collect();
        let expected = case.get("trace").and_then(JsonValue::as_array);
        assert_eq!(Some(trace.as_slice()), expected, "{name}");

        // Nothing half written is left beside it.
        let files = path.parent().and_then(|folder| fs::read_dir(folder).ok());
        assert_eq!(
            files.map_or(0, Iterator::count),
            usize::from(found),
            "{name}"
        );
    }
}

#[test]
fn every_weight_has_the_same_power_of_ten() {
    for pair in list("exponents") {
        let pair = pair.as_array().expect("a pair");
        let value = number(pair.first());
        let expected = number(pair.get(1));
        assert_eq!(f64::from(weight_exponent(value)), expected, "{value:e}");
        assert_eq!(f64::from(weight_exponent(-value)), expected, "-{value:e}");
    }
}

#[test]
fn a_power_of_ten_starts_at_the_same_number() {
    for step in list("exponentSteps") {
        let step = step.as_array().expect("a step");
        let first = number(step.first());
        let exponent = number(step.get(1));
        assert_eq!(f64::from(weight_exponent(first)), exponent, "{first:e}");
        let below = f64::from(weight_exponent(first.next_down()));
        assert_eq!(below, exponent - 1.0, "below {first:e}");
    }
}

#[test]
fn neurons_are_listed_in_the_same_order() {
    let neuron = |uuid: &str, squash: &str| {
        let text = |text: &str| JsonValue::String(text.to_string());
        JsonValue::Object(JsonObject::from_pairs([
            ("type".to_string(), text("hidden")),
            ("uuid".to_string(), text(uuid)),
            ("squash".to_string(), text(squash)),
            ("bias".to_string(), JsonValue::Number(1.0)),
        ]))
    };
    let change = JsonValue::parse(r#"{"type":"change-squash"}"#).expect("a change");
    for pair in list("collation").windows(2) {
        let [first, second] = pair else {
            panic!("a pair")
        };
        let (first, second) = (
            first.as_str().expect("a word"),
            second.as_str().expect("a word"),
        );
        let creature = JsonObject::from_pairs([
            (
                "neurons".to_string(),
                JsonValue::Array(vec![neuron(second, "Second"), neuron(first, "First")]),
            ),
            ("synapses".to_string(), JsonValue::Array(vec![])),
        ]);
        let candidate = Candidate {
            change: fields(&change),
            creature: &creature,
        };
        let key = build_cache_key(&candidate).expect("a name");
        assert!(
            key.find("First") < key.find("Second"),
            "{first:?} {second:?}"
        );
    }
}

/// The files of `case`, written with their ages, and the time they are aged
/// from.
fn cache_of(case: &JsonObject) -> (TempDir, SystemTime) {
    let folder = TempDir::new().expect("a folder");
    let now = number(case.get("now")) as i64;
    for file in case
        .get("files")
        .and_then(JsonValue::as_array)
        .expect("files")
    {
        let file = file.as_array().expect("a file");
        let path = folder.path().join(file[0].as_str().expect("a path"));
        fs::create_dir_all(path.parent().expect("a folder")).expect("a folder");
        fs::write(&path, " ".repeat(number(file.get(2)) as usize)).expect("a file");
        let file_time = time(now - number(file.get(1)) as i64);
        let opened = File::options().write(true).open(&path).expect("the file");
        opened.set_modified(file_time).expect("a time");
    }
    (folder, time(now))
}

fn time(milliseconds: i64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_millis(milliseconds as u64)
}

fn assert_left(case: &JsonObject, folder: &Path) {
    let left = case
        .get("left")
        .and_then(JsonValue::as_array)
        .expect("a list");
    for file in case
        .get("files")
        .and_then(JsonValue::as_array)
        .expect("files")
    {
        let name = &file.as_array().expect("a file")[0];
        assert_eq!(
            folder.join(name.as_str().expect("a path")).exists(),
            left.contains(name),
            "{}: {name}",
            text(case, "name")
        );
    }
}

fn ttl(case: &JsonObject) -> Duration {
    Duration::from_millis(number(case.get("ttlMs")) as u64)
}

#[test]
fn the_same_entries_are_evicted() {
    for case in list("eviction").iter().map(fields) {
        let (folder, now) = cache_of(case);
        let limit = number(case.get("maxEntries")) as usize;
        let stats = prune_cache(folder.path(), limit, ttl(case), now).expect("pruned");
        let expected = fields(case.get("stats").expect("stats"));
        let expected = CacheStatistics {
            entry_count: number(expected.get("entryCount")) as usize,
            total_bytes: number(expected.get("totalBytes")) as u64,
            evicted_count: number(expected.get("evictedCount")) as usize,
        };
        assert_eq!(stats, expected, "{}", text(case, "name"));
        assert_left(case, folder.path());
    }
}

#[test]
fn the_same_obsolete_entries_are_evicted() {
    for case in list("obsolete").iter().map(fields) {
        let (folder, now) = cache_of(case);
        let evicted = prune_obsolete(folder.path(), ttl(case), now).expect("pruned");
        assert_eq!(evicted, number(case.get("stats")) as usize);
        assert_left(case, folder.path());
    }
}

/// A recorded case to break, and an empty cache.
fn a_case() -> (&'static JsonObject, TempDir) {
    (
        fields(&list("entries")[0]),
        TempDir::new().expect("a folder"),
    )
}

fn failure(case: &JsonObject) -> Failure<'_> {
    Failure {
        candidate: candidate(case),
        base: None,
        metadata: fields(case.get("metadata").expect("metadata")),
        discovery_version: None,
        rust_request: None,
    }
}

/// The error, which must be about the file or folder at `path`.
fn cause<T: std::fmt::Debug>(result: Result<T, Error>, path: &Path) -> String {
    match result {
        Err(Error::File { path: named, cause }) => {
            assert_eq!(named, path);
            cause
        }
        other => panic!("expected an error about {}, got {other:?}", path.display()),
    }
}

/// The first `record` of a run has nowhere to write yet.
#[test]
fn the_folders_of_an_entry_are_made_when_they_are_missing() {
    let (case, folder) = a_case();
    let cache = folder.path().join("nested/cache/folder");
    record(&cache, &failure(case), Timestamp::UNIX_EPOCH).expect("written");
    assert!(is_cached(&cache, &candidate(case)).expect("a hit"));
}

/// A worker that could not evaluate a candidate answers an infinite error,
/// which is `null` in JSON.
#[test]
fn an_error_that_is_not_a_number_gives_no_reduction() {
    let (case, folder) = a_case();
    let metadata = JsonValue::parse(r#"{"error":null,"originalError":0.5}"#).expect("metadata");
    let failure = Failure {
        metadata: fields(&metadata),
        ..failure(case)
    };
    let entry = record(folder.path(), &failure, Timestamp::UNIX_EPOCH).expect("written");
    let entry = entry.expect("an entry");
    assert_eq!(entry.get("error"), Some(&JsonValue::Null));
    assert_eq!(entry.get("originalError"), Some(&JsonValue::Number(0.5)));
    assert_eq!(entry.get("actualErrorReduction"), None);
}

#[test]
fn a_damaged_entry_is_an_error_and_not_a_miss() {
    let (case, folder) = a_case();
    let path = folder.path().join(text(case, "path"));
    fs::create_dir_all(path.parent().expect("a folder")).expect("a folder");
    for (content, expected) in [
        ("", "the cached failure is not JSON"),
        (
            "{\"wireSchemaVersion\": 2",
            "the cached failure is not JSON",
        ),
        ("{\"wireSchemaVersion\": 1}", "expected 2, found 1"),
        ("{}", "expected 2, found none"),
        ("[]", "expected 2, found none"),
    ] {
        fs::write(&path, content).expect("a file");
        let cause = cause(is_cached(folder.path(), &candidate(case)), &path);
        assert!(cause.contains(expected), "{content:?}: {cause}");
    }
}

#[test]
fn a_folder_in_place_of_an_entry_is_an_error() {
    let (case, folder) = a_case();
    let path = folder.path().join(text(case, "path"));
    fs::create_dir_all(&path).expect("a folder");
    let found = cause(is_cached(folder.path(), &candidate(case)), &path);
    assert!(
        found.starts_with("cannot read the cached failure"),
        "{found}"
    );

    let now = Timestamp::UNIX_EPOCH;
    let written = cause(record(folder.path(), &failure(case), now), &path);
    assert!(
        written.starts_with("cannot write the cached failure"),
        "{written}"
    );
}

#[test]
fn a_cache_that_is_not_a_folder_is_an_error() {
    let (case, folder) = a_case();
    let cache = folder.path().join("cache");
    fs::write(&cache, "a file").expect("a file");
    let path = cache.join(text(case, "path"));
    cause(is_cached(&cache, &candidate(case)), &path);
    cause(record(&cache, &failure(case), Timestamp::UNIX_EPOCH), &path);
    let now = SystemTime::now();
    cause(prune_cache(&cache, 1, Duration::ZERO, now), &cache);
    cause(prune_obsolete(&cache, Duration::ZERO, now), &cache);
}

#[test]
fn a_cache_that_is_not_there_is_empty() {
    let (case, folder) = a_case();
    let cache = folder.path().join("cache");
    let now = SystemTime::now();
    assert!(!is_cached(&cache, &candidate(case)).expect("a miss"));
    let stats = prune_cache(&cache, 1, Duration::ZERO, now).expect("pruned");
    assert_eq!(stats, CacheStatistics::default());
    assert_eq!(
        prune_obsolete(&cache, Duration::ZERO, now).expect("pruned"),
        0
    );
}

#[test]
fn an_entry_that_was_never_finished_goes_when_it_is_old() {
    let (_, folder) = a_case();
    let kind = folder.path().join("add-neurons");
    fs::create_dir(&kind).expect("a folder");
    let unfinished = kind.join(".abc.tmp");
    fs::write(&unfinished, "half").expect("a file");
    let day = Duration::from_hours(24);

    let stats = prune_cache(folder.path(), 9, day, SystemTime::now()).expect("pruned");
    assert_eq!(stats, CacheStatistics::default());
    assert!(unfinished.exists());

    let later = SystemTime::now() + 2 * day;
    let stats = prune_cache(folder.path(), 9, day, later).expect("pruned");
    assert_eq!(stats, CacheStatistics::default());
    assert!(!unfinished.exists());
}

#[test]
fn a_weight_that_is_not_a_number_is_an_error() {
    let (case, _) = a_case();
    let change = r#"{"type":"add-neurons","neuronDetails":{"incomingWeight":1,"outgoingWeight":1,"bias":null}}"#;
    let change = JsonValue::parse(change).expect("a change");
    let candidate = Candidate {
        change: fields(&change),
        creature: candidate(case).creature,
    };
    assert_eq!(
        build_cache_key(&candidate),
        Err(Error::invalid(
            "a discovery candidate has a bias that is not a number: null"
        ))
    );
}

#[cfg(unix)]
#[test]
fn others_can_read_an_entry() {
    use std::os::unix::fs::PermissionsExt;

    let (case, folder) = a_case();
    record(folder.path(), &failure(case), Timestamp::UNIX_EPOCH).expect("written");
    let plain = folder.path().join("plain");
    fs::write(&plain, "").expect("a file");
    let mode = |path: &Path| fs::metadata(path).expect("a file").permissions().mode();
    assert_eq!(mode(&folder.path().join(text(case, "path"))), mode(&plain));
}
