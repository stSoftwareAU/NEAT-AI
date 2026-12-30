//! Replays of the success cache, against what the TypeScript that this replaced
//! made of the same caches.

mod common;

use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime};

use common::scripted::{
    GoOn, Scored, as_text, files, flag, lines_of, recorded_lines, rounded, rows, scripted,
    write_files,
};
use common::{fields, given, number, sorted, text};
use neat_ai::Error;
use neat_ai::discovery::replay::{Outcome, Replay};
use neat_ai::discovery::scoring::Evaluate;
use neat_ai::discovery::search::Control;
use neat_core::{Creature, JsonObject, JsonValue};
use tempfile::TempDir;

fn recorded() -> Vec<JsonObject> {
    lines_of("replay/replays.jsonl")
}

/// The replay of a recorded case, with its cache in `folder`.
fn replay(case: &JsonObject, folder: &Path) -> Replay {
    let cache = folder.join("successes");
    write_files(case, &cache);
    let creature = case.get("creature").expect("a creature").to_string();
    Replay {
        creature: Arc::new(Creature::from_json(&creature).expect("a creature")),
        id: text(case, "id").to_string(),
        cache,
        threads: number(case.get("threads")) as usize,
        cost_of_growth: number(case.get("costOfGrowth")),
        most: number(case.get("maxSingles")) as usize,
        verify: flag(case, "verify"),
        rescore: flag(case, "rescore"),
        deadline: None,
        seed: Some(number(case.get("seed")) as u32),
    }
}

/// The time in whole milliseconds, as the replay reads it. With a part of one a
/// deadline of now would still lie ahead.
fn now() -> f64 {
    let since = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH);
    since.expect("it is after 1970").as_millis() as f64
}

fn answer(replay: &Replay, outcome: &Outcome) -> String {
    let answer = outcome.answer(replay).expect("an answer");
    sorted(&JsonValue::Object(answer))
}

fn recorded_answer(case: &JsonObject) -> String {
    sorted(case.get("result").expect("a result"))
}

/// The names of the entries in use, and of those put aside.
fn entries(folder: &Path) -> [Vec<String>; 2] {
    ["successes", "obsolete"].map(|cache| files(&folder.join(cache), folder).into_keys().collect())
}

fn recorded_entries(case: &JsonObject) -> [Vec<String>; 2] {
    ["left", "archived"].map(|name| {
        let names = rows(case, name).iter().filter_map(JsonValue::as_str);
        let mut names: Vec<_> = names.map(str::to_string).collect();
        names.sort();
        names
    })
}

#[test]
fn discovery_replay_queue_parity() {
    for case in &recorded() {
        let name = text(case, "name");
        let folder = TempDir::new().expect("a folder");
        let mut replay = replay(case, folder.path());
        let scripted = scripted(case, case);
        let scored = Mutex::new(Vec::new());
        // Time runs out at the start, or once all singles were scored.
        let stop = given(case, "stop").and_then(JsonValue::as_str);
        let late = match stop {
            Some("start") => 0.0,
            Some("singles") => 400.0,
            _ => 1e9,
        };
        let tasks = rows(case, "tasks").len();
        replay.deadline = Some(now() + late);
        let deadline = replay.deadline.expect("it was just set");
        let evaluator = Scored(|creature: &Creature, go_on: GoOn| {
            let count = {
                let mut scored = scored.lock().expect("nobody failed");
                scored.push(as_text(creature));
                scored.len()
            };
            while stop.is_some() && count == tasks && now() < deadline {
                thread::sleep(Duration::from_millis(5));
            }
            scripted.error(creature, go_on)
        });
        let control = Control::default();
        let outcome = replay.run(&evaluator, &control).expect("an outcome");

        assert_eq!(answer(&replay, &outcome), recorded_answer(case), "{name}");
        // Several threads score at a time, so there is no order.
        let mut scored = scored.into_inner().expect("nobody failed");
        let tasks = rows(case, "tasks").iter();
        let mut tasks: Vec<_> = tasks.map(|task| sorted(&rounded(task))).collect();
        scored.sort();
        tasks.sort();
        assert_eq!(scored, tasks, "{name}");
        let lines = control.take_log().lines.into_iter();
        let lines: Vec<_> = lines
            .map(|line| (line.level.as_str().to_string(), line.text))
            .collect();
        // TypeScript said this once for each process.
        let once = "Weight/bias magnitude overflow";
        let recorded = recorded_lines(case).filter(|(_, text)| !text.contains(once));
        assert_eq!(lines, recorded.collect::<Vec<_>>(), "{name}");
        assert_eq!(entries(folder.path()), recorded_entries(case), "{name}");
    }
}

/// A replay in which two changes and their combination help, and one does not.
struct Helpful {
    folder: TempDir,
    replay: Replay,
    case: JsonObject,
}

impl Helpful {
    fn new() -> Self {
        let is_wanted = |case: &JsonObject| {
            let result = fields(case.get("result").expect("a result"));
            given(case, "stop").is_none()
                && number(result.get("pruned")) > 0.0
                && number(result.get("evaluatedCombos")) > 0.0
        };
        let case = recorded().into_iter().find(is_wanted).expect("a case");
        let folder = TempDir::new().expect("a folder");
        let replay = replay(&case, folder.path());
        Self {
            folder,
            replay,
            case,
        }
    }

    fn singles(&self) -> usize {
        let result = fields(self.case.get("result").expect("a result"));
        number(result.get("evaluatedSingles")) as usize
    }

    fn assert_nothing_put_aside(&self) {
        let [used, aside] = entries(self.folder.path());
        assert_eq!(aside, Vec::<String>::new());
        assert_eq!(
            used.len(),
            fields(self.case.get("files").expect("files"))
                .iter()
                .count()
        );
    }
}

/// Stops the replay while the creature numbered `at` is scored.
fn stopping<'a>(case: &'a JsonObject, control: &'a Control, at: usize) -> impl Evaluate + use<'a> {
    let scripted = scripted(case, case);
    let count = AtomicUsize::new(0);
    Scored(move |creature: &Creature, go_on: GoOn| {
        if count.fetch_add(1, Ordering::SeqCst) == at {
            control.stop("asked to");
            assert!(!go_on());
            return Ok(None);
        }
        scripted.error(creature, go_on)
    })
}

#[test]
fn a_replay_that_is_stopped_before_all_singles_are_scored_tries_and_moves_nothing() {
    let mut helpful = Helpful::new();
    helpful.replay.threads = 1;
    for at in 0..=helpful.singles() {
        let control = Control::default();
        let evaluator = stopping(&helpful.case, &control, at);
        let outcome = helpful.replay.run(&evaluator, &control);
        let outcome = outcome.expect("a stop is no error");
        assert!(outcome.timed_out);
        assert_eq!(outcome.original, None);
        assert!(outcome.tried.is_empty() && outcome.best().is_none());
        assert_eq!(outcome.archived, 0);
        helpful.assert_nothing_put_aside();
    }
}

#[test]
fn a_replay_that_is_stopped_later_answers_with_its_single_changes() {
    let mut helpful = Helpful::new();
    helpful.replay.threads = 1;
    let control = Control::default();
    let singles = helpful.singles();
    let evaluator = stopping(&helpful.case, &control, singles + 1);
    let outcome = helpful.replay.run(&evaluator, &control);
    let outcome = outcome.expect("a stop is no error");
    assert!(outcome.timed_out);
    assert_eq!(outcome.tried.len(), singles);
    assert!(outcome.archived > 0);
    let best = outcome.best().expect("one of them helped");
    assert_eq!(best.entries.len(), 1);
}

#[test]
fn a_creature_that_cannot_be_scored_ends_the_replay_with_its_error() {
    let helpful = Helpful::new();
    let scripted = scripted(&helpful.case, &helpful.case);
    let count = AtomicUsize::new(0);
    let evaluator = Scored(|creature: &Creature, go_on: GoOn| {
        if count.fetch_add(1, Ordering::SeqCst) == 1 {
            return Err(Error::Analysis("out of order".to_string()));
        }
        scripted.error(creature, go_on)
    });
    let failure = helpful.replay.run(&evaluator, &Control::default());
    let failure = failure.expect_err("a creature could not be scored");
    assert!(failure.to_string().contains("out of order"), "{failure}");
    helpful.assert_nothing_put_aside();
}

#[test]
fn a_damaged_entry_ends_the_replay_with_an_error_that_names_it() {
    let helpful = Helpful::new();
    let damaged = helpful.replay.cache.join("add-neurons/damaged.json");
    fs::create_dir_all(damaged.parent().expect("a folder")).expect("a folder");
    fs::write(&damaged, "{").expect("a file");
    let evaluator = scripted(&helpful.case, &helpful.case);
    let failure = helpful.replay.run(&evaluator, &Control::default());
    let failure = failure.expect_err("the entry cannot be read");
    assert!(failure.to_string().contains("damaged.json"), "{failure}");
}

#[test]
fn an_empty_cache_has_nothing_to_try() {
    let helpful = Helpful::new();
    fs::remove_dir_all(&helpful.replay.cache).expect("the cache goes");
    let evaluator = scripted(&helpful.case, &helpful.case);
    let outcome = helpful.replay.run(&evaluator, &Control::default());
    let outcome = outcome.expect("an outcome");
    assert!(outcome.original.is_some() && outcome.tried.is_empty());
    assert!(!outcome.timed_out);
}
