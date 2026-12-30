//! What follows a search, against what the TypeScript that this replaced made of
//! the same proposals.

mod common;

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Mutex};
use std::thread;
use std::time::Duration;

use common::{fields, given, number, sorted, text};
use neat_ai::Error;
use neat_ai::discovery::cycle::{Cycle, Evaluate, Limits, Minimums, Outcome};
use neat_ai::discovery::search::Control;
use neat_ai::discovery::subnetwork_index::SharedIndex;
use neat_ai_discovery::get_library_version_internal;
use neat_core::{Creature, JsonObject, JsonValue};
use tempfile::TempDir;

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

type GoOn<'a> = &'a mut dyn FnMut() -> bool;

/// Scores creatures with a closure.
struct Scored<F>(F);

impl<F> Evaluate for Scored<F>
where
    F: Fn(&Creature, GoOn) -> Result<Option<f64>, Error> + Sync,
{
    fn error(&self, creature: &Creature, go_on: GoOn) -> Result<Option<f64>, Error> {
        self.0(creature, go_on)
    }
}

/// Gives each creature the error that was recorded for it.
fn scripted(case: &JsonObject, run: &JsonObject) -> impl Evaluate {
    let mut errors = HashMap::new();
    for (creature, error) in list(run, "tasks").iter().zip(list(case, "errors")) {
        errors
            .entry(sorted(creature))
            .or_insert(number(Some(error)));
    }
    Scored(move |creature: &Creature, _: GoOn| {
        let creature = as_text(creature);
        let error = errors.get(&creature);
        Ok(Some(*error.unwrap_or_else(|| {
            panic!("this creature was not scored before: {creature}")
        })))
    })
}

fn as_text(creature: &Creature) -> String {
    let creature = creature.to_json().expect("a creature can be written");
    sorted(&JsonValue::parse(&creature).expect("a creature is JSON"))
}

fn recorded() -> Vec<JsonObject> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/fixtures/discovery/cycle/cycles.jsonl"
    );
    let text = fs::read_to_string(path).expect("the recorded cycles are in the repository");
    let about = get_library_version_internal().expect("NEAT-AI-Discovery is linked");
    let about = JsonValue::parse(&about).expect("its answer is JSON");
    let version = fields(&about).get("version").and_then(JsonValue::as_str);
    let text = text.replace("<discovery>", version.expect("a version"));
    text.lines()
        .map(|line| fields(&JsonValue::parse(line).expect("a line is JSON")).clone())
        .collect()
}

fn list<'a>(object: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    let list = given(object, name).and_then(JsonValue::as_array);
    list.unwrap_or_default()
}

fn flag(case: &JsonObject, name: &str) -> bool {
    given(case, name).is_some_and(JsonValue::is_truthy)
}

/// The cycle of a recorded case, with its caches in `folder`.
fn cycle(case: &JsonObject, folder: &Path) -> Cycle {
    for (path, entry) in given(case, "files")
        .iter()
        .flat_map(|files| fields(files).iter())
    {
        let path = folder.join("successes").join(path);
        fs::create_dir_all(path.parent().expect("it is in a folder")).expect("a new folder");
        fs::write(path, entry.to_string()).expect("a new entry");
    }
    let creature = case.get("creature").expect("a creature").to_string();
    let count_in = |object, name, usual| {
        let object = given(case, object).map(fields);
        object.map_or(usual, |object| number(object.get(name)) as usize)
    };
    let folder_if = |name, wanted| flag(case, wanted).then(|| folder.join(name));
    Cycle {
        creature: Arc::new(Creature::from_json(&creature).expect("a creature")),
        discovery: fields(case.get("discovery").expect("a discovery")).clone(),
        threads: number(case.get("threads")) as usize,
        cost_of_growth: number(case.get("costOfGrowth")),
        minimums: Minimums {
            add_neurons: count_in("minimums", "addNeurons", 1),
            add_synapses: count_in("minimums", "addSynapses", 1),
            change_squash: count_in("minimums", "changeSquash", 1),
            removals: count_in("minimums", "removeLowImpact", 3),
        },
        success_cache: folder_if("successes", "successCache"),
        failure_cache: folder_if("failures", "failureCache"),
        cache_limits: Some(Limits {
            successes: count_in("cache", "successMaxEntries", 10_000),
            failures: count_in("cache", "failureMaxEntries", 50_000),
            ttl: 30 * DAY,
            archive_ttl: 7 * DAY,
        }),
        index_size: 50_000,
        index: SharedIndex::default(),
        archive: folder.join(".discovery/candidates"),
        summarise: !flag(case, "quiet"),
        colours: true,
        trace_failures: false,
        verbose: flag(case, "verbose"),
        seed: Some(number(case.get("seed")) as u32),
    }
}

/// `text` without what differs from one run to the next.
fn steady(text: &str, folder: &Path) -> String {
    let text = text.replace(&*folder.to_string_lossy(), "<dir>");
    let is_digit = |letter: char| letter.is_ascii_digit() || letter == '.';
    let mut parts: Vec<_> = text.split(" ms").collect();
    let last = parts.pop().expect("a split has a part");
    let mut text: String = parts
        .iter()
        .map(|part| format!("{}# ms", part.trim_end_matches(is_digit)))
        .collect();
    text.push_str(last);
    if let Some((before, after)) = text.split_once("Re-scoring complete: ")
        && let Some((_, after)) = after.split_once(" total")
    {
        text = format!("{before}Re-scoring complete: # total{after}");
    }
    without_times(&text)
}

/// `text` with `<now>` for each time such as `2026-12-29T10:11:12.5Z` and
/// `20261229-101112-`.
fn without_times(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(letter) = rest.chars().next() {
        match after_time(rest) {
            Some(after) => {
                out.push_str("<now>");
                rest = after;
            }
            None => {
                out.push(letter);
                rest = &rest[letter.len_utf8()..];
            }
        }
    }
    out
}

/// What follows the time that `text` starts with.
fn after_time(text: &str) -> Option<&str> {
    let has_shape = |shape: &str| {
        let is_so = |(letter, wanted)| match wanted {
            b'0' => u8::is_ascii_digit(&letter),
            _ => letter == wanted,
        };
        text.len() >= shape.len() && text.bytes().zip(shape.bytes()).all(is_so)
    };
    if has_shape("0000-00-00T") {
        let is_time = |letter: char| letter.is_ascii_digit() || ":.-".contains(letter);
        text[11..].trim_start_matches(is_time).strip_prefix('Z')
    } else if has_shape("00000000-000000-") {
        Some(&text[15..])
    } else {
        None
    }
}

/// The files in `folder` and what is in them.
fn files(folder: &Path, root: &Path) -> BTreeMap<String, String> {
    fn add(folder: &Path, paths: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(folder).into_iter().flatten() {
            let path = entry.expect("an entry").path();
            if path.is_dir() {
                add(&path, paths);
            } else {
                paths.push(path);
            }
        }
    }
    let mut paths = Vec::new();
    add(folder, &mut paths);
    let read = |path: PathBuf| {
        let text = steady(&fs::read_to_string(&path).expect("a text"), root);
        let name = path.strip_prefix(folder).expect("a file in the folder");
        let name = without_times(&name.to_string_lossy());
        (
            name,
            JsonValue::parse(&text).map_or(text, |value| sorted(&value)),
        )
    };
    paths.into_iter().map(read).collect()
}

fn recorded_files(run: &JsonObject, name: &str) -> BTreeMap<String, String> {
    let files = fields(run.get(name).expect("the recorded files"));
    let files = files.iter();
    files
        .map(|(name, content)| {
            let content = match content {
                JsonValue::String(text) => text.clone(),
                value => sorted(value),
            };
            (name.to_string(), content)
        })
        .collect()
}

/// What was logged from the search's end on. Several threads score at a time, so
/// their lines have no order.
fn log(lines: impl Iterator<Item = (String, String)>) -> [Vec<String>; 2] {
    let lines = lines.map(|(level, text)| format!("{level} {text}"));
    let is_ours = |line: &String| {
        ![
            "Worker initialisation completed",
            "Starting discovery for creature",
            "Discovery phase completed",
            "Total discoveryDir run",
            "Rust library loaded",
            // TypeScript said this once for each process.
            "Weight/bias magnitude overflow",
        ]
        .iter()
        .any(|theirs| line.contains(theirs))
    };
    let (mut results, others) = lines
        .filter(is_ours)
        .partition::<Vec<_>, _>(|line| line.contains("Evaluation result"));
    results.sort();
    [others, results]
}

fn recorded_lines(run: &JsonObject) -> impl Iterator<Item = (String, String)> {
    list(run, "lines").iter().map(|line| {
        let line = line.as_array().expect("a level and a text");
        let part = |at: usize| line[at].as_str().expect("a text").to_string();
        (part(0), part(1))
    })
}

/// What the caller is told, without how long it took.
fn answer(cycle: &Cycle, outcome: &Outcome, folder: &Path) -> String {
    let mut answer = outcome.answer(text(&cycle.discovery, "ID"));
    answer.remove("reScoringTime");
    let answer = steady(&JsonValue::Object(answer).to_string(), folder);
    sorted(&JsonValue::parse(&answer).expect("the answer is JSON"))
}

#[test]
fn discovery_cycle_end_to_end_parity() {
    for case in &recorded() {
        let folder = TempDir::new().expect("a folder");
        let root = folder.path();
        let mut cycle = cycle(case, root);
        let first_seed = cycle.seed.expect("a seed");
        for (at, run) in (0..).zip(list(case, "runs").iter().map(fields)) {
            let name = format!("{}, run {at}", text(case, "name"));
            cycle.seed = Some(first_seed + at);
            let control = Control::default();
            let outcome = cycle
                .run(&scripted(case, run), &control)
                .expect("an outcome");

            assert_eq!(
                answer(&cycle, &outcome, root),
                recorded_answer(run),
                "{name}"
            );
            let ours = control.take_log().lines.into_iter().map(|line| {
                let level = line.level.as_str().to_string();
                (level, steady(&line.text, root))
            });
            assert_eq!(log(ours), log(recorded_lines(run)), "{name}");
            for cache in ["successes", "failures"] {
                let ours = files(&root.join(cache), root);
                let theirs = recorded_files(run, cache);
                // Entries of the same millisecond have no order to be evicted in.
                if given(case, "cache").is_some() {
                    assert_eq!(ours.len(), theirs.len(), "{cache} of {name}");
                } else {
                    assert_eq!(ours, theirs, "{cache} of {name}");
                }
            }
            if given(run, "archive").is_some() {
                let archive = files(&cycle.archive, root);
                assert_eq!(archive, recorded_files(run, "archive"), "{name}");
            }
            fs::remove_dir_all(&cycle.archive).expect("each cycle files what it did");
        }
    }
}

fn recorded_answer(run: &JsonObject) -> String {
    sorted(run.get("result").expect("a result"))
}

/// A cycle that scores many creatures, some of which help.
struct Busy {
    folder: TempDir,
    cycle: Cycle,
    case: JsonObject,
}

impl Busy {
    fn new() -> Self {
        let mut cases = recorded().into_iter();
        let case = cases.find(|case| text(case, "name") == "31 loops, 1 / 0");
        let case = case.expect("a case by that name");
        let folder = TempDir::new().expect("a folder");
        let cycle = cycle(&case, folder.path());
        assert_eq!(cycle.threads, 4);
        Self {
            folder,
            cycle,
            case,
        }
    }

    fn first_run(&self) -> &JsonObject {
        fields(&list(&self.case, "runs")[0])
    }

    fn run(&self, evaluator: &dyn Evaluate) -> Result<Outcome, Error> {
        self.cycle.run(evaluator, &Control::default())
    }

    /// Nothing that a cycle keeps was written.
    fn assert_nothing_kept(&self) {
        let written = files(self.folder.path(), self.folder.path());
        assert_eq!(written, BTreeMap::new());
    }
}

#[test]
fn the_order_in_which_creatures_are_done_changes_nothing() {
    let busy = Busy::new();
    let run = busy.first_run();
    let scripted = scripted(&busy.case, run);
    let started = AtomicUsize::new(0);
    let done = Mutex::new(Vec::new());
    let outcome = busy.run(&Scored(|creature: &Creature, go_on: GoOn| {
        let at = started.fetch_add(1, Ordering::SeqCst);
        // Of each four, the first is done last.
        thread::sleep(Duration::from_millis(15 * (3 - at as u64 % 4)));
        let error = scripted.error(creature, go_on);
        done.lock().expect("nobody failed").push(at);
        error
    }));
    let done = done.into_inner().expect("nobody failed");
    assert!(!done.is_sorted(), "they were done in order");
    let outcome = outcome.expect("an outcome");
    let answer = answer(&busy.cycle, &outcome, busy.folder.path());
    assert_eq!(answer, recorded_answer(run));
}

#[test]
fn as_many_creatures_are_scored_at_a_time_as_there_are_threads() {
    let busy = Busy::new();
    let scripted = scripted(&busy.case, busy.first_run());
    let (started, active) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let most = AtomicUsize::new(0);
    let all_four = Barrier::new(4);
    let outcome = busy.run(&Scored(|creature: &Creature, go_on: GoOn| {
        let now = active.fetch_add(1, Ordering::SeqCst) + 1;
        most.fetch_max(now, Ordering::SeqCst);
        // The first four only go on once all of them have started.
        if started.fetch_add(1, Ordering::SeqCst) < 4 {
            all_four.wait();
        }
        thread::sleep(Duration::from_millis(2));
        let error = scripted.error(creature, go_on);
        active.fetch_sub(1, Ordering::SeqCst);
        error
    }));
    outcome.expect("an outcome");
    assert_eq!(most.into_inner(), 4);
}

#[test]
fn a_cycle_that_was_stopped_accepts_and_keeps_nothing() {
    // One is stopped in the first phase, one in the second, and one while its
    // very last creature is scored.
    let tasks = list(Busy::new().first_run(), "tasks").len();
    for stop_at in [2, tasks - 2, tasks - 1] {
        let busy = Busy::new();
        let scripted = scripted(&busy.case, busy.first_run());
        let control = Control::default();
        let started = AtomicUsize::new(0);
        let evaluator = Scored(|creature: &Creature, go_on: GoOn| {
            if started.fetch_add(1, Ordering::SeqCst) == stop_at {
                control.stop("the worker ends");
                assert!(!go_on());
            }
            // The score still arrives, and too late.
            scripted.error(creature, go_on)
        });
        let refused = busy.cycle.run(&evaluator, &control);
        let refused = refused.expect_err("it was stopped");
        assert_eq!(refused.to_string(), "the worker ends");
        // No more were started than the other threads had begun.
        assert!(started.into_inner() <= stop_at + 4);
        busy.assert_nothing_kept();
    }
}

#[test]
fn a_creature_that_cannot_be_scored_fails_the_cycle() {
    let busy = Busy::new();
    let scripted = scripted(&busy.case, busy.first_run());
    let started = AtomicUsize::new(0);
    let refused = busy.run(&Scored(|creature: &Creature, go_on: GoOn| {
        match started.fetch_add(1, Ordering::SeqCst) {
            3 => Err(Error::Analysis("the disk is gone".to_string())),
            _ => scripted.error(creature, go_on),
        }
    }));
    let refused = refused.expect_err("one was not scored");
    assert_eq!(refused.to_string(), "the disk is gone");
    assert!(started.into_inner() <= 3 + 4);
    busy.assert_nothing_kept();
}

#[test]
fn an_entry_that_cannot_be_read_fails_the_cycle_and_is_named() {
    for cache in ["successes", "failures"] {
        let busy = Busy::new();
        let scripted = scripted(&busy.case, busy.first_run());
        // One cycle fills the caches, and the next finds them damaged.
        busy.run(&scripted).expect("an outcome");
        let folder = busy.folder.path().join(cache);
        let mut entries = files(&folder, busy.folder.path()).into_keys();
        let names: Vec<_> = entries
            .by_ref()
            .filter(|name| name.ends_with(".json"))
            .collect();
        for name in &names {
            fs::write(folder.join(name), "{").expect("a damaged entry");
        }
        let refused = busy.run(&scripted).expect_err("no entry can be read");
        let Error::File { path, .. } = &refused else {
            panic!("this does not name the file: {refused}");
        };
        let name = path.strip_prefix(&folder).expect("a file of the cache");
        assert!(
            names.iter().any(|known| Path::new(known) == name),
            "{refused}"
        );
    }
}

#[test]
fn a_search_that_found_nothing_scores_only_its_own_creature() {
    let mut busy = Busy::new();
    busy.cycle.discovery.retain(|name, _| name == "ID");
    let outcome = busy.run(&Scored(|_: &Creature, _: GoOn| Ok(Some(0.25))));
    let outcome = outcome.expect("an outcome");
    assert_eq!(outcome.evaluated.len(), 1);
    assert_eq!(outcome.evaluated[0].error, 0.25);
    assert!(outcome.improvements.is_empty());
    let answer = outcome.answer("d");
    assert!(answer.get("improvement").is_none());
    assert_eq!(
        files(&busy.folder.path().join("failures"), busy.folder.path()),
        BTreeMap::new()
    );
}

#[test]
fn an_error_that_is_no_number_never_wins() {
    let busy = Busy::new();
    let original = as_text(&busy.cycle.creature);
    let control = Control::default();
    let evaluator = Scored(|creature: &Creature, _: GoOn| {
        let is_original = as_text(creature) == original;
        Ok(Some(if is_original { 0.5 } else { f64::NAN }))
    });
    let outcome = busy.cycle.run(&evaluator, &control).expect("an outcome");
    assert!(outcome.improvements.is_empty());
    for candidate in &outcome.evaluated[1..] {
        assert_eq!(candidate.error, 9_007_199_254_740_991.0);
    }
    let log = control.take_log().lines;
    let warnings = log
        .iter()
        .filter(|line| line.text.contains("The mean error of a creature is NaN"));
    assert_eq!(warnings.count(), outcome.evaluated.len() - 1);
}

#[test]
fn a_trace_says_why_a_change_was_expected_to_help() {
    let traces = |trace_failures| {
        let mut busy = Busy::new();
        busy.cycle.trace_failures = trace_failures;
        let scripted = scripted(&busy.case, busy.first_run());
        let control = Control::default();
        busy.cycle.run(&scripted, &control).expect("an outcome");
        let log = control.take_log().lines;
        log.iter()
            .filter(|line| line.text.contains("[PREDICTION TRACE]"))
            .count()
    };
    assert_eq!(traces(false), 0);
    assert!(traces(true) > 0);
}
