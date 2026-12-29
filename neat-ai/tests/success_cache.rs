//! The success cache and the subnetwork index against what the TypeScript
//! version did: the same bytes, the same entry kept, the same lists, the same
//! hashes and the same entries forgotten.
//!
//! See `test/fixtures/discovery/success-cache/README.md` for how the cases were
//! recorded.

use std::fmt::Debug;
use std::fs;
use std::path::Path;
use std::sync::LazyLock;

use jiff::Timestamp;
use neat_ai::Error;
use neat_ai::discovery::cache_entry::Attempt;
use neat_ai::discovery::cache_key::cache_file_path;
use neat_ai::discovery::subnetwork_index::{SubnetworkIndex, Wiring, focal_neuron};
use neat_ai::discovery::success_cache::{archive, list, record, successful_removals};
use neat_core::{JsonObject, JsonValue};
use tempfile::TempDir;

mod common;
use common::{attempt, fields, given, number, text};

static INPUTS: LazyLock<JsonValue> = LazyLock::new(|| common::cases("failure-cache"));
static CASES: LazyLock<JsonValue> = LazyLock::new(|| common::cases("success-cache"));

fn recorded(name: &str) -> &'static [JsonValue] {
    common::list(&CASES, name)
}

fn recorded_texts(name: &str) -> Vec<&'static str> {
    let texts = recorded(name).iter().map(JsonValue::as_str);
    texts.map(|text| text.expect("a text")).collect()
}

/// What goes into the case called `name`.
fn input(name: &str) -> &'static JsonObject {
    let mut inputs = common::list(&INPUTS, "entries").iter().map(fields);
    inputs
        .find(|input| text(input, "name") == name)
        .expect("a case of the failure cache")
}

fn now() -> Timestamp {
    let now = text(fields(&CASES), "now");
    now.parse().expect("a time")
}

fn put(folder: &Path, path: &str, contents: &str) {
    let path = folder.join(path);
    fs::create_dir_all(path.parent().expect("a folder")).expect("made");
    fs::write(path, contents).expect("written");
}

/// The files of the list `name`, as pairs of path and contents.
fn put_all(folder: &Path, name: &str) {
    for file in recorded(name) {
        let [path, contents] = file.as_array().expect("a pair") else {
            panic!("not a pair");
        };
        let (path, contents) = (path.as_str(), contents.as_str());
        put(folder, path.expect("a path"), contents.expect("text"));
    }
}

/// The recorded cache: what the candidates wrote and the files made by hand.
fn whole_cache() -> TempDir {
    let folder = TempDir::new().expect("a folder");
    let cache = folder.path().join("success");
    for case in recorded("entries").iter().map(fields) {
        put(&cache, text(case, "path"), text(case, "entry"));
    }
    put_all(&cache, "folder");
    put_all(&folder.path().join("obsolete"), "obsolete");
    folder
}

/// The error, which must be about the file or folder at `path`.
fn cause<T: Debug>(result: Result<T, Error>, path: &Path) -> String {
    match result {
        Err(Error::File { path: named, cause }) => {
            assert_eq!(named, path);
            cause
        }
        other => panic!("expected an error about {}, got {other:?}", path.display()),
    }
}

#[test]
fn the_same_bytes_are_written() {
    for case in recorded("entries").iter().map(fields) {
        let name = text(case, "name");
        let folder = TempDir::new().expect("a folder");
        let success = Attempt {
            discovery_version: None,
            ..attempt(input(name))
        };
        let written = record(folder.path(), &success, now()).expect(name);
        assert!(written.is_some(), "{name}");
        let path = folder.path().join(text(case, "path"));
        let contents = fs::read_to_string(path).expect(name);
        assert_eq!(contents, text(case, "entry"), "{name}");
    }
}

#[test]
fn the_better_of_two_successes_is_kept() {
    for case in recorded("collisions").iter().map(fields) {
        let name = text(case, "name");
        let folder = TempDir::new().expect("a folder");
        let success = Attempt {
            metadata: fields(case.get("metadata").expect("metadata")),
            ..attempt(input("change-squash"))
        };
        let existing = case.get("existing").expect("an entry").to_string();
        let path = cache_file_path(folder.path(), &success.candidate).expect("a path");
        put(folder.path(), path.to_str().expect("text"), &existing);

        let written = record(folder.path(), &success, now()).expect(name);
        let replaced = given(case, "replaced") == Some(&JsonValue::Bool(true));
        assert_eq!(written.is_some(), replaced, "{name}");
        let left = fs::read_to_string(&path).expect(name);
        assert_eq!(left != existing, replaced, "{name}");
    }
}

#[test]
fn a_success_needs_its_scores() {
    let folder = TempDir::new().expect("a folder");
    let metadata = JsonValue::parse(r#"{"scoreDelta":1}"#).expect("metadata");
    let success = Attempt {
        metadata: fields(&metadata),
        ..attempt(input("change-squash"))
    };
    let error = record(folder.path(), &success, now()).expect_err("no score");
    assert!(error.to_string().contains("candidateScore"), "{error}");
}

#[test]
fn the_same_entries_are_listed() {
    let folder = whole_cache();
    let cache = folder.path().join("success");
    let entries = list(&cache).expect("a list");
    // By folder and then by file, whatever order the disk has them in.
    let places: Vec<_> = entries
        .iter()
        .map(|entry| (text(entry, "changeType"), text(entry, "key")))
        .collect();
    assert!(places.is_sorted(), "{places:?}");

    let mut keys: Vec<_> = places.into_iter().map(|(_, key)| key).collect();
    let mut expected = recorded_texts("listed");
    keys.sort_unstable();
    expected.sort_unstable();
    assert_eq!(keys, expected);
    assert_eq!(list(&folder.path().join("nowhere")).expect("none"), vec![]);
}

/// The TypeScript cache wrote beside the entry first, and left that file when
/// it was stopped.
#[test]
fn a_file_that_was_never_finished_is_not_an_entry() {
    let folder = TempDir::new().expect("a folder");
    put(
        folder.path(),
        "remove-neuron/v2_a.tmp-1766900000000.json",
        "{",
    );
    put(folder.path(), "remove-neuron/.x1.tmp", "{");
    assert_eq!(list(folder.path()).expect("none"), vec![]);
    assert_eq!(successful_removals(folder.path()).expect("none"), vec![]);
}

#[test]
fn a_damaged_entry_is_an_error_that_names_it() {
    let input = attempt(input("remove-neuron"));
    for (contents, expected) in [
        (r#"{"wireSchemaVersion": 2"#, "not JSON"),
        (
            r#"{"wireSchemaVersion": 2, "key": "a"}"#,
            "it has no changeType",
        ),
        (
            r#"{"wireSchemaVersion": 2, "changeType": "a"}"#,
            "it has no key",
        ),
    ] {
        let folder = TempDir::new().expect("a folder");
        let cache = folder.path();
        let path = cache_file_path(cache, &input.candidate).expect("a path");
        put(cache, path.to_str().expect("text"), contents);
        assert!(cause(list(cache), &path).contains(expected), "{expected}");
        let found = successful_removals(cache);
        assert!(cause(found, &path).contains(expected), "{expected}");
    }
    // Writing over one that is damaged or of another version would lose it.
    for (contents, expected) in [("{", "not JSON"), ("{}", "found none")] {
        let folder = TempDir::new().expect("a folder");
        let path = cache_file_path(folder.path(), &input.candidate).expect("a path");
        put(folder.path(), path.to_str().expect("text"), contents);
        let written = record(folder.path(), &input, now());
        assert!(cause(written, &path).contains(expected), "{expected}");
        assert_eq!(fs::read_to_string(path).expect("still there"), contents);
    }
}

#[test]
fn the_same_removals_are_found() {
    let folder = whole_cache();
    let mut removals = successful_removals(&folder.path().join("success")).expect("a list");
    removals.sort_by(|a, b| a.neuron_uuid.cmp(&b.neuron_uuid));
    let expected = recorded("removals");
    assert_eq!(removals.len(), expected.len());
    for (removal, expected) in removals.iter().zip(expected.iter().map(fields)) {
        assert_eq!(removal.neuron_uuid, text(expected, "neuronUuid"));
        assert_eq!(removal.timestamp, text(expected, "timestamp"));
        for (found, name) in [
            (removal.score_delta, "scoreDelta"),
            (removal.candidate_score, "candidateScore"),
            (removal.original_score, "originalScore"),
        ] {
            assert_eq!(found, number(expected.get(name)), "{name}");
        }
    }
}

/// The first success of a run has nowhere to go yet.
#[test]
fn a_success_can_be_listed_as_soon_as_it_is_written() {
    let folder = TempDir::new().expect("a folder");
    let cache = folder.path().join("nested/cache");
    let success = attempt(input("coordinated-every-operation"));
    let written = record(&cache, &success, now()).expect("written");
    let listed = list(&cache).expect("a list");
    assert_eq!(listed, [written.expect("an entry")]);
}

/// A write that was cut short leaves its half beside the entry, which stays as
/// it was until a whole one takes its place.
#[test]
fn a_write_that_was_cut_short_loses_nothing() {
    let folder = TempDir::new().expect("a folder");
    let cache = folder.path();
    let better = JsonValue::parse(r#"{"scoreDelta":9,"candidateScore":9}"#).expect("metadata");
    let first = attempt(input("remove-neuron"));
    let better = Attempt {
        metadata: fields(&better),
        ..first
    };
    let entry = record(cache, &first, now()).expect("written");
    let entry = entry.expect("an entry");
    put(
        cache,
        "remove-neuron/.abc.tmp",
        r#"{"wireSchemaVersion": 2,"#,
    );
    assert_eq!(list(cache).expect("a list"), [entry]);

    let entry = record(cache, &better, now()).expect("written");
    let entry = entry.expect("a better entry");
    assert_eq!(number(entry.get("scoreDelta")), 9.0);
    assert_eq!(list(cache).expect("a list"), [entry]);
}

#[test]
fn a_folder_in_place_of_an_entry_is_an_error() {
    let folder = TempDir::new().expect("a folder");
    let success = attempt(input("remove-neuron"));
    let path = cache_file_path(folder.path(), &success.candidate).expect("a path");
    fs::create_dir_all(&path).expect("a folder");
    let found = cause(record(folder.path(), &success, now()), &path);
    assert!(found.starts_with("cannot read the cache entry"), "{found}");
}

#[test]
fn a_cache_that_is_not_a_folder_is_an_error() {
    let folder = TempDir::new().expect("a folder");
    let cache = folder.path().join("success");
    fs::write(&cache, "a file").expect("a file");
    let success = attempt(input("remove-neuron"));
    let path = cache_file_path(&cache, &success.candidate).expect("a path");
    cause(record(&cache, &success, now()), &path);
    cause(list(&cache), &cache);
    let removals = successful_removals(&cache);
    cause(removals, &cache.join("remove-low-impact"));
    let archived = archive(&cache, "remove-neuron", "v2_a");
    cause(archived, &cache.join("remove-neuron/v2_a.json"));
}

/// Files that cannot be opened. An administrator can open any file, so there is
/// nothing to see when the tests run as one.
#[cfg(unix)]
#[test]
fn an_entry_that_may_not_be_read_is_an_error() {
    use std::os::unix::fs::PermissionsExt;

    let folder = TempDir::new().expect("a folder");
    let success = attempt(input("remove-neuron"));
    let path = cache_file_path(folder.path(), &success.candidate).expect("a path");
    put(folder.path(), path.to_str().expect("text"), "{}");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).expect("closed");
    if fs::read(&path).is_ok() {
        return;
    }
    for found in [
        cause(record(folder.path(), &success, now()), &path),
        cause(list(folder.path()), &path),
        cause(successful_removals(folder.path()), &path),
    ] {
        assert!(found.starts_with("cannot read the cache entry"), "{found}");
    }
}

/// Only the two folders of removals count, and only entries that name the
/// neuron by its UUID.
#[test]
fn other_successes_are_not_removals() {
    let folder = TempDir::new().expect("a folder");
    let cache = folder.path();
    assert_eq!(successful_removals(cache).expect("none"), vec![]);
    fs::create_dir(cache.join("remove-neuron")).expect("a folder");
    assert_eq!(successful_removals(cache).expect("none"), vec![]);

    let removal = |change_type: &str, named: &str| {
        format!(
            r#"{{"wireSchemaVersion":2,"key":"a","changeType":"{change_type}","rustRequest":{{"removalCandidate":{{{named}}}}}}}"#
        )
    };
    let named = r#""neuronUuid":"hidden-1""#;
    for change_type in ["add-synapses", "change-squash"] {
        let entry = removal(change_type, named);
        put(cache, &format!("{change_type}/a.json"), &entry);
    }
    let numbered = removal("remove-neuron", r#""neuronId":7000"#);
    put(cache, "remove-neuron/a.json", &numbered);
    assert_eq!(successful_removals(cache).expect("none"), vec![]);

    let entry = removal("remove-neuron", named);
    put(cache, "remove-neuron/b.json", &entry);
    assert_eq!(successful_removals(cache).expect("one").len(), 1);
}

#[test]
fn entries_move_to_the_same_place_in_the_archive() {
    let folder = whole_cache();
    let cache = folder.path().join("success");
    for key in recorded_texts("moved") {
        archive(&cache, "remove-low-impact", key).expect(key);
        let path = cache.join(format!("remove-low-impact/{key}.json"));
        assert!(!path.exists(), "{key}");
    }
    let archived = folder.path().join("obsolete/remove-low-impact");
    assert_eq!(fs::read_dir(&archived).expect("a folder").count(), 2);
    for file in recorded("archived") {
        let file = file.as_array().expect("a pair");
        let path = folder.path().join("obsolete");
        let path = path.join(file[0].as_str().expect("a path"));
        let contents = fs::read_to_string(path).expect("archived");
        assert_eq!(Some(contents.as_str()), file[1].as_str());
    }
}

#[test]
fn only_an_entry_of_the_cache_can_be_archived() {
    let folder = TempDir::new().expect("a folder");
    let cache = folder.path().join("success");
    // Nothing there, so nothing to do and no folders to make.
    archive(&cache, "remove-neuron", "v2_a").expect("nothing to do");
    assert!(!folder.path().join("obsolete").exists());

    put(folder.path(), "other.json", "{}");
    for (change_type, key) in [
        ("..", "other"),
        ("a/b", "c"),
        ("a", "../../other"),
        ("", "c"),
    ] {
        let error = archive(&cache, change_type, key).expect_err("outside the cache");
        assert!(error.to_string().contains("no cache entry is named"));
    }

    // A file where the archive should be.
    put(&cache, "remove-neuron/v2_a.json", "{}");
    put(folder.path(), "obsolete", "");
    let path = cache.join("remove-neuron/v2_a.json");
    let moved = archive(&cache, "remove-neuron", "v2_a");
    assert!(cause(moved, &path).contains("cannot archive"));
    assert!(path.exists());
}

#[test]
fn neurons_have_the_same_patterns() {
    for case in recorded("patterns").iter().map(fields) {
        let input = input(text(case, "case"));
        let creature = fields(input.get(text(case, "of")).expect("a creature"));
        let wiring = Wiring::new(creature).expect("wiring");
        let hashes = fields(case.get("hashes").expect("hashes"));
        for (uuid, hash) in hashes.iter() {
            let pattern = wiring.pattern(uuid).expect(uuid);
            assert_eq!(pattern.as_deref(), hash.as_str(), "{uuid}");
        }
        assert_eq!(wiring.pattern("nowhere").expect("none"), None);

        // Constants cannot change, so nothing was tried on them.
        let expected: Vec<_> = common::list(&JsonValue::Object(creature.clone()), "neurons")
            .iter()
            .map(fields)
            .filter(|neuron| text(neuron, "type") != "constant")
            .map(|neuron| wiring.pattern(text(neuron, "uuid")).expect("a pattern"))
            .collect();
        let patterns = wiring.patterns().expect("patterns");
        assert_eq!(patterns.into_iter().map(Some).collect::<Vec<_>>(), expected);
    }
}

#[test]
fn the_same_neuron_is_what_a_change_is_about() {
    for case in recorded("entries").iter().map(fields) {
        let name = text(case, "name");
        let focal = given(case, "focal").and_then(JsonValue::as_str);
        let input = attempt(input(name));
        assert_eq!(focal_neuron(input.candidate.change), focal, "{name}");

        let pattern = focal.zip(input.base).and_then(|(focal, base)| {
            let wiring = Wiring::new(base).expect(name);
            wiring.pattern(focal).expect(name)
        });
        let indexed = number(case.get("indexed")) == 1.0;
        assert_eq!(pattern.is_some(), indexed, "{name}");
    }
}

#[test]
fn a_full_index_forgets_the_same_entries() {
    let limit = number(fields(&CASES).get("limit")) as usize;
    let mut index = SubnetworkIndex::new(limit);
    for (at, step) in recorded("forgetting").iter().map(fields).enumerate() {
        let pattern = text(step, "pattern");
        if text(step, "step") == "insert" {
            index.insert(pattern, text(step, "key"));
        } else {
            let found = step.get("found").and_then(JsonValue::as_array);
            let found: Vec<_> = found
                .expect("a list")
                .iter()
                .map(|key| key.as_str().expect("a key"))
                .collect();
            assert_eq!(index.look_up(pattern), found, "step {at}");
        }
        assert_eq!(
            index.count(),
            number(step.get("count")) as usize,
            "step {at}"
        );
    }
}

#[test]
fn an_index_of_no_size_stays_empty() {
    let mut index = SubnetworkIndex::new(0);
    index.insert("pattern", "key");
    assert_eq!(index.count(), 0);
    assert_eq!(index.look_up("pattern"), Vec::<String>::new());
}
