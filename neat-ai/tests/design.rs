//! Intelligent design, held to what the TypeScript did with the same numbers.

mod common;

use std::cell::{Cell, RefCell};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use common::{fields, fixture, given, number, sorted, text};
use neat_ai::Error;
use neat_ai::design::knowledge::{clean, hidden_neurons, to_test};
use neat_ai::design::{Design, EvaluateTogether, Found, Scan};
use neat_ai::discovery::scoring::{Evaluate, Scorer};
use neat_ai::discovery::search::Control;
use neat_ai::evolve::scorer_program::{Batch, Cohort, Measured};
use neat_core::{Creature, JsonObject, JsonValue};
use rust_scorer::cost::CostKind;
use tempfile::TempDir;

fn rows(cases: &JsonValue) -> impl Iterator<Item = &JsonObject> {
    let rows = cases.as_array().unwrap_or_default();
    assert!(!rows.is_empty(), "there are no recorded cases");
    rows.iter().map(fields)
}

fn items<'a>(case: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    let list = case.get(name).and_then(JsonValue::as_array);
    list.unwrap_or_else(|| panic!("no list named {name}"))
}

fn creature(value: Option<&JsonValue>) -> Creature {
    let value = value.expect("a creature").to_string();
    Creature::from_json(&value).expect("a recorded creature is valid")
}

/// The training data of a case, on disk, and what measures creatures on it.
fn scorer(case: &JsonObject) -> (TempDir, Scorer) {
    let folder = tempfile::tempdir().expect("a folder");
    let file = folder.path().join("0.bin");
    let rows = items(case, "rows").iter();
    let numbers = rows.flat_map(|row| row.as_array().expect("a row"));
    let bytes: Vec<u8> = numbers
        .flat_map(|value| (number(Some(value)) as f32).to_le_bytes())
        .collect();
    fs::write(&file, bytes).expect("the data is written");
    let options = fields(case.get("options").expect("options"));
    let scorer = Scorer {
        files: vec![file],
        cost: CostKind::from_name(text(options, "costName")).expect("a cost"),
        output_weights: None,
        feedback_loop: matches!(options.get("feedbackLoop"), Some(JsonValue::Bool(true))),
    };
    (folder, scorer)
}

fn cost_of_growth(case: &JsonObject) -> f64 {
    let options = fields(case.get("options").expect("options"));
    number(options.get("costOfGrowth"))
}

/// The TypeScript scored with single numbers, and Rust adds up in another order.
fn close(found: f64, expected: f64) -> bool {
    found == expected || (found - expected).abs() <= 1e-6 * expected.abs().max(1e-3)
}

/// `text` with what comes after `score: `, and the numbers in that.
fn message(text: &str) -> (String, Vec<f64>) {
    let Some((words, numbers)) = text.split_once(" score: ") else {
        return (text.to_string(), vec![]);
    };
    let numbers = numbers.split(" improved by ");
    let numbers = numbers.map(|number| number.parse().expect("a number"));
    (words.to_string(), numbers.collect())
}

fn assert_message(found: &str, expected: &str, case: usize) {
    let ((found, numbers), (expected, wanted)) = (message(found), message(expected));
    assert_eq!(found, expected, "case {case}");
    assert_eq!(numbers.len(), wanted.len(), "case {case}");
    for (found, wanted) in numbers.into_iter().zip(wanted) {
        // A small difference between two scores has few digits left.
        assert!(
            (found - wanted).abs() <= 1e-5 * wanted.abs().max(0.1),
            "case {case}: {found} is not {wanted}"
        );
    }
}

/// Compares two creatures but for the last digits of what says how well they do.
fn assert_creature(found: &Creature, expected: &JsonValue, case: usize) {
    let mut found = found.clone();
    let mut expected = creature(Some(expected));
    for name in ["score", "error"] {
        let read = |creature: &Creature| creature.tags().get(name).map(str::to_string);
        let (now, then) = (read(&found), read(&expected));
        assert_eq!(now.is_some(), then.is_some(), "case {case}: {name}");
        if let (Some(now), Some(then)) = (now, then) {
            let numbers = (now.parse().expect("one"), then.parse().expect("one"));
            assert!(
                close(numbers.0, numbers.1),
                "case {case}: {name} {now} {then}"
            );
            found.tags_mut().set(name, &then);
        }
    }
    let said = |creature: &Creature| creature.tags().get("intelligentDesign").map(str::to_string);
    if let (Some(now), Some(then)) = (said(&found), said(&expected)) {
        assert_message(&now, &then, case);
        found.tags_mut().set("intelligentDesign", &then);
    }
    expected = Creature::from_json(&expected.to_json().expect("it is written")).expect("valid");
    let as_text = |creature: &Creature| {
        let text = creature.to_json().expect("a creature can be written");
        sorted(&JsonValue::parse(&text).expect("a creature is JSON"))
    };
    assert_eq!(as_text(&found), as_text(&expected), "case {case}");
}

const ALTERNATIVES: [&str; 20] = [
    "GELU",
    "Swish",
    "LeakyReLU",
    "Mish",
    "SELU",
    "ELU",
    "TANH",
    "LOGISTIC",
    "Softplus",
    "ArcTan",
    "SOFTSIGN",
    "HARD_TANH",
    "BENT_IDENTITY",
    "SINE",
    "Cosine",
    "ABSOLUTE",
    "Cube",
    "ISRU",
    "LogSigmoid",
    "GAUSSIAN",
];

fn scan(case: &JsonObject, folder: &Path, threads: usize) -> Scan {
    let names = |list: &[JsonValue]| {
        let names = list.iter().map(|name| name.as_str().expect("a name"));
        names.map(str::to_string).collect()
    };
    Scan {
        creature: creature(case.get("creature")),
        target: text(case, "target").to_string(),
        outputs: false,
        alternatives: match given(case, "alternatives") {
            Some(_) => names(items(case, "alternatives")),
            None => ALTERNATIVES.map(str::to_string).to_vec(),
        },
        folder: folder.to_path_buf(),
        epsilon: given(case, "epsilon").map_or(1e-8, |value| number(Some(value))),
        most: given(case, "maxImprovements").map_or(12, |value| number(Some(value)) as usize),
        threads,
        time: Duration::from_secs(600),
        enough_after: None,
        seed: Some(number(case.get("seed")) as u32),
    }
}

/// Runs the scan of `case` and checks all that came of it.
fn assert_scan(at: usize, case: &JsonObject, threads: usize) {
    let (_data, scorer) = scorer(case);
    let folder = tempfile::tempdir().expect("a folder");
    let control = Control::default();
    let design = Design {
        evaluator: &scorer,
        control: &control,
        cost_of_growth: cost_of_growth(case),
        best_score: number(case.get("bestScore")),
    };
    let scan = scan(case, folder.path(), threads);
    let found = scan.run(&design).expect("the scan works");

    assert!(!found.timed_out);
    let expected = items(case, "improvements");
    assert_eq!(found.improvements.len(), expected.len(), "case {at}");
    for (found, expected) in found.improvements.iter().zip(expected.iter().map(fields)) {
        assert_eq!(found.uuid, text(expected, "uuid"), "case {at}");
        assert_eq!(found.squash, text(expected, "squash"), "case {at}");
        assert!(
            close(found.score, number(expected.get("score"))),
            "case {at}"
        );
        assert_eq!(found.path, folder.path().join(text(expected, "path")));
        assert_message(&found.message, text(expected, "message"), at);
    }
    let tally = (found.tested, found.failed, found.tested + found.failed);
    let count = |name| number(case.get(name)) as usize;
    let then = (count("tested"), count("failed"), count("attempted"));
    assert_eq!(tally, then, "case {at}");
    let failures = found.failures.iter().map(|failure| {
        let stage = if failure.is_alternative {
            "alternative"
        } else {
            "target"
        };
        (failure.uuid.as_str(), failure.squash.as_str(), stage)
    });
    let errors = items(case, "errors").iter().map(fields);
    let errors = errors.map(|e| (text(e, "uuid"), text(e, "squash"), text(e, "stage")));
    assert_eq!(failures.collect::<Vec<_>>(), errors.collect::<Vec<_>>());
    let progress = items(case, "progress").last().map(|last| {
        let last = last.as_array().expect("a pair");
        (number(last.first()) as usize, number(last.get(1)) as usize)
    });
    assert_eq!(control.take_progress(), progress, "case {at}");

    // The files are those that the improvements name, and no other.
    let files = fields(case.get("files").expect("files"));
    let written = fs::read_dir(folder.path()).expect("the folder is there");
    let written = written.map(|file| file.expect("a file").file_name());
    assert_eq!(written.count(), files.iter().count(), "case {at}");
    for (name, expected) in files.iter() {
        let written = fs::read_to_string(folder.path().join(name)).expect("the file is there");
        assert!(written.starts_with("{\n \""), "one space for each level");
        let written = Creature::from_json(&written).expect("a creature");
        assert_creature(&written, expected, at);
    }

    let combined = design.combine(&scan.creature, &found.improvements);
    let (combined, said) = combined.expect("they fit together");
    let expected = fields(case.get("combined").expect("an outcome"));
    assert_message(&said, text(expected, "message"), at);
    match combined {
        Some(creature) => {
            assert_creature(&creature, expected.get("creature").expect("a creature"), at);
        }
        None => assert!(expected.get("creature") == case.get("creature")),
    }
}

#[test]
fn a_scan_finds_and_writes_the_same() {
    let cases = fixture("intelligent-design/scans.json");
    for (at, case) in rows(&cases).enumerate() {
        assert_scan(at, case, 1);
    }
}

#[test]
fn many_threads_find_what_one_does() {
    let cases = fixture("intelligent-design/scans.json");
    // With a limit it depends on who is first.
    let whole = rows(&cases)
        .enumerate()
        .filter(|(_, case)| given(case, "maxImprovements").is_none())
        .filter(|(_, case)| number(case.get("failed")) < 1.5);
    let mut tried = 0;
    for (at, case) in whole {
        assert_scan(at, case, 4);
        tried += 1;
    }
    assert!(tried > 20);
}

#[test]
fn known_squashes_are_applied_the_same() {
    let cases = fixture("intelligent-design/changes.json");
    for (at, case) in rows(&cases).enumerate() {
        let (_data, scorer) = scorer(case);
        let design = Design {
            evaluator: &scorer,
            control: &Control::default(),
            cost_of_growth: cost_of_growth(case),
            best_score: 0.0,
        };
        let changes = items(case, "squashes").iter().map(|change| {
            let change = change.as_array().expect("a pair");
            let name = |at: usize| change[at].as_str().expect("a name");
            (name(0), name(1))
        });
        let start = creature(case.get("creature"));
        let (changed, score) = design.change(&start, changes).expect("they are allowed");
        assert!(close(score.score, number(case.get("score"))), "case {at}");
        assert!(close(score.error, number(case.get("error"))), "case {at}");
        assert_creature(&changed, case.get("changed").expect("a creature"), at);
    }
}

/// Says how well a creature does without any training data.
struct Judge<F>(F);

impl<F> Evaluate for Judge<F>
where
    F: Fn(&Creature, &mut dyn FnMut() -> bool) -> Result<Option<f64>, Error> + Sync,
{
    fn error(
        &self,
        creature: &Creature,
        go_on: &mut dyn FnMut() -> bool,
    ) -> Result<Option<f64>, Error> {
        self.0(creature, go_on)
    }
}

/// A creature with `count` hidden neurons beside each other, each a TANH.
fn row_of(count: usize) -> Creature {
    let hidden = (0..count).map(|at| {
        format!(r#"{{"type":"hidden","uuid":"hidden-{at}","bias":0.5,"squash":"TANH"}},"#)
    });
    let synapses: Vec<_> =
        (0..count)
            .map(|at| format!(r#"{{"fromUUID":"input-0","toUUID":"hidden-{at}","weight":1}}"#))
            .chain((0..count).map(|at| {
                format!(r#"{{"fromUUID":"hidden-{at}","toUUID":"output-0","weight":1}}"#)
            }))
            .collect();
    let text = format!(
        r#"{{"input":1,"output":1,"forwardOnly":true,"neurons":[{}{}],"synapses":[{}]}}"#,
        hidden.collect::<String>(),
        r#"{"type":"output","uuid":"output-0","bias":0,"squash":"IDENTITY"}"#,
        synapses.join(",")
    );
    Creature::from_json(&text).expect("the creature is valid")
}

/// A scan of `creature` for GELU, one neuron at a time.
fn simple(creature: Creature, folder: &Path) -> Scan {
    Scan {
        creature,
        target: "GELU".to_string(),
        outputs: false,
        alternatives: vec![],
        folder: folder.to_path_buf(),
        epsilon: 1e-8,
        most: 12,
        threads: 1,
        time: Duration::from_secs(60),
        enough_after: None,
        seed: Some(1),
    }
}

/// Runs `scan` with `judge` in place of training data. The creature as it is has an
/// error of 1, and a changed one has to do better.
fn judged<F>(scan: &Scan, control: &Control, judge: F) -> Result<Found, Error>
where
    F: Fn(&Creature, &mut dyn FnMut() -> bool) -> Result<Option<f64>, Error> + Sync,
{
    let before = scan.creature.structure();
    scan.run(&Design {
        evaluator: &Judge(|creature: &Creature, go_on: &mut dyn FnMut() -> bool| {
            if creature.structure() == before {
                return Ok(Some(1.0));
            }
            judge(creature, go_on)
        }),
        control,
        cost_of_growth: 0.0,
        best_score: -1.0,
    })
}

fn said(control: &Control) -> Vec<String> {
    let log = control.take_log().lines.into_iter();
    log.map(|line| line.text).collect()
}

fn count_files(folder: &Path) -> usize {
    fs::read_dir(folder).expect("the folder is there").count()
}

/// Waits until `go_on` says no.
fn hang(go_on: &mut dyn FnMut() -> bool) -> Result<Option<f64>, Error> {
    while go_on() {
        std::thread::sleep(Duration::from_millis(1));
    }
    Ok(None)
}

#[test]
fn time_running_out_keeps_what_is_found() {
    for threads in [1, 3] {
        let folder = tempfile::tempdir().expect("a folder");
        let scan = Scan {
            time: Duration::from_millis(300),
            threads,
            ..simple(row_of(6), folder.path())
        };
        let (control, calls) = (Control::default(), AtomicUsize::new(0));
        let found = judged(&scan, &control, |_, go_on| {
            match calls.fetch_add(1, Ordering::Relaxed) {
                0 => Ok(Some(0.5)),
                _ => hang(go_on),
            }
        });
        let found = found.expect("time running out is no mistake");
        assert!(found.timed_out);
        assert_eq!((found.tested, found.failed), (1, 0));
        assert_eq!(found.improvements.len(), 1);
        assert_eq!(count_files(folder.path()), 1);
        assert_eq!(control.take_progress(), Some((1, 6)));
        assert!(said(&control).contains(&"Timeout after: 300ms".to_string()));
    }
}

#[test]
fn time_that_runs_out_after_the_last_neuron_does_not_count() {
    let folder = tempfile::tempdir().expect("a folder");
    let scan = Scan {
        time: Duration::from_millis(50),
        ..simple(row_of(1), folder.path())
    };
    let found = judged(&scan, &Control::default(), |_, _| {
        std::thread::sleep(Duration::from_millis(60));
        Ok(Some(2.0))
    });
    let found = found.expect("the scan works");
    assert!(!found.timed_out);
    assert_eq!(found.tested, 1);
}

#[test]
fn a_stop_ends_the_scan_and_leaves_the_files() {
    let folder = tempfile::tempdir().expect("a folder");
    let scan = Scan {
        threads: 2,
        ..simple(row_of(6), folder.path())
    };
    let (control, calls) = (Control::default(), AtomicUsize::new(0));
    let stopped = judged(&scan, &control, |_, go_on| {
        match calls.fetch_add(1, Ordering::Relaxed) {
            0 => Ok(Some(0.5)),
            1 => {
                while count_files(folder.path()) == 0 {
                    std::thread::sleep(Duration::from_millis(1));
                }
                control.stop("the test is over");
                Ok(None)
            }
            _ => hang(go_on),
        }
    });
    let cause = stopped.expect_err("a stop is an error").to_string();
    assert!(cause.contains("the test is over"), "{cause}");
    assert!(count_files(folder.path()) >= 1);
}

#[test]
fn a_file_that_cannot_be_written_ends_the_scan() {
    let folder = tempfile::tempdir().expect("a folder");
    let blocked = folder.path().join("a file");
    fs::write(&blocked, "in the way").expect("it is written");
    let scan = Scan {
        alternatives: vec!["Swish".to_string()],
        ..simple(row_of(6), &blocked)
    };
    let calls = AtomicUsize::new(0);
    let failed = judged(&scan, &Control::default(), |_, _| {
        calls.fetch_add(1, Ordering::Relaxed);
        Ok(Some(0.5))
    });
    assert!(matches!(failed, Err(Error::File { .. })), "{failed:?}");
    assert_eq!(calls.into_inner(), 1, "nothing is tried after that");
    assert_eq!(count_files(folder.path()), 1);
}

#[test]
fn creatures_without_a_score_are_counted() {
    let folder = tempfile::tempdir().expect("a folder");
    let scan = Scan {
        threads: 4,
        ..simple(row_of(30), folder.path())
    };
    let found = judged(&scan, &Control::default(), |_, _| {
        Err(Error::Analysis("no data".to_string()))
    });
    let found = found.expect("the scan goes on");
    assert_eq!((found.tested, found.failed), (0, 30));
    assert_eq!(found.failures.len(), 25);
    assert_eq!(found.failures[0].cause.to_string(), "no data");
    assert!(found.improvements.is_empty());
    assert_eq!(count_files(folder.path()), 0);
}

#[test]
fn an_alternative_without_a_score_leaves_the_improvement() {
    let folder = tempfile::tempdir().expect("a folder");
    let names = ["Swish", "TANH", "GELU", "Mish"];
    let scan = Scan {
        alternatives: names.map(str::to_string).to_vec(),
        ..simple(row_of(1), folder.path())
    };
    let found = judged(&scan, &Control::default(), |creature, _| {
        match creature.structure().neurons[0].squash.as_deref() {
            Some("GELU") => Ok(Some(0.5)),
            Some("Swish") => Err(Error::Analysis("no score".to_string())),
            Some("Mish") => Ok(Some(0.6)),
            other => panic!("{other:?} was tried twice"),
        }
    });
    let found = found.expect("the scan works");
    assert_eq!((found.tested, found.failed), (2, 1));
    assert!(found.failures[0].is_alternative);
    assert_eq!(found.improvements[0].squash, "GELU");
    assert_eq!(count_files(folder.path()), 1);
}

#[test]
fn a_neuron_that_may_not_change_is_left_out() {
    let folder = tempfile::tempdir().expect("a folder");
    let mut creature = row_of(3);
    creature
        .set_neuron_frozen("hidden-1", true)
        .expect("there is such a neuron");
    let control = Control::default();
    let found = judged(
        &simple(creature.clone(), folder.path()),
        &control,
        |_, _| Ok(Some(0.5)),
    );
    let found = found.expect("the scan works");
    let mut better: Vec<_> = found.improvements.iter().map(|one| &*one.uuid).collect();
    better.sort_unstable();
    assert_eq!(better, ["hidden-0", "hidden-2"]);
    let about = "Neuron hidden-1 cannot adopt GELU: ";
    assert!(said(&control).iter().any(|line| line.starts_with(about)));

    // None of them has three synapses.
    let scan = Scan {
        target: "IF".to_string(),
        ..simple(creature, folder.path())
    };
    let found = judged(&scan, &control, |_, _| panic!("there is nothing to score"));
    assert_eq!(found.expect("that is no mistake").tested, 0);
    assert_eq!(said(&control).len(), 3);
}

#[test]
fn a_change_that_does_nothing_is_no_improvement() {
    let folder = tempfile::tempdir().expect("a folder");
    let scan = simple(row_of(3), folder.path());
    let changed = |creature: &Creature, uuid: &str| {
        let squashes = hidden_neurons(creature);
        squashes.contains(&(uuid.to_string(), "GELU".to_string()))
    };
    // The caller's scorer rounds in another way: it found an error of 1.
    let judge = |creature: &Creature, _: &mut dyn FnMut() -> bool| {
        let error = if changed(creature, "hidden-1") {
            0.5
        } else {
            1.0 - 5e-7
        };
        Ok(Some(error))
    };
    let found = scan.run(&Design {
        evaluator: &Judge(judge),
        control: &Control::default(),
        cost_of_growth: 0.0,
        best_score: -1.0,
    });
    let found = found.expect("the scan works");
    assert_eq!(found.tested, 3);
    let better: Vec<_> = found.improvements.iter().map(|one| &*one.uuid).collect();
    assert_eq!(better, ["hidden-1"]);
    assert_eq!(count_files(folder.path()), 1);
}

#[test]
fn a_creature_with_nothing_to_change_is_not_scored() {
    let folder = tempfile::tempdir().expect("a folder");
    let control = Control::default();
    let scan = Scan {
        target: "TANH".to_string(),
        ..simple(row_of(3), folder.path())
    };
    let found = judged(&scan, &control, |_, _| panic!("there is nothing to score"));
    let found = found.expect("that is no mistake");
    assert_eq!((found.tested, found.failed), (0, 0));
    assert!(!found.timed_out);
    assert!(said(&control)[0].starts_with("Intelligent design skipped"));
}

#[test]
fn an_unknown_squash_is_refused_before_any_work() {
    let folder = tempfile::tempdir().expect("a folder");
    let [mut target, mut alternative] = [(), ()].map(|()| simple(row_of(3), folder.path()));
    target.target = "NONE".to_string();
    alternative.alternatives.push("NONE".to_string());
    for scan in [target, alternative] {
        let refused = judged(&scan, &Control::default(), |_, _| panic!("no work"));
        assert!(matches!(refused, Err(Error::Invalid(_))), "{refused:?}");
    }
}

/// Scores a call at a time with the function in it, which gets what each creature has
/// for a squash at each neuron. `limit` is the longest that a call may take.
struct Together<F> {
    limit: Option<Duration>,
    judge: F,
}

impl<F> EvaluateTogether for Together<F>
where
    F: Fn(&[Vec<String>]) -> Result<Option<Batch>, Error>,
{
    fn limit(&self) -> Option<Duration> {
        self.limit
    }

    fn measure(
        &self,
        creatures: &mut dyn Iterator<Item = String>,
        _: &dyn Fn() -> bool,
    ) -> Result<Option<Batch>, Error> {
        let squashes = creatures.map(|text| {
            let creature = Creature::from_json(&text).expect("the creature is valid");
            let neurons = creature.structure().neurons.iter();
            neurons
                .map(|neuron| neuron.squash.clone().unwrap_or_default())
                .collect()
        });
        (self.judge)(&squashes.collect::<Vec<_>>())
    }
}

/// Runs `scan` with so many creatures in a call of `judge`. The best score is -1.
fn judged_together<F>(
    scan: &Scan,
    control: &Control,
    size: usize,
    limit: Option<Duration>,
    judge: F,
) -> Result<Found, Error>
where
    F: Fn(&[Vec<String>]) -> Result<Option<Batch>, Error>,
{
    let design = Design {
        evaluator: &Judge(|_: &Creature, _: &mut dyn FnMut() -> bool| {
            panic!("the other scorer has the work")
        }),
        control,
        cost_of_growth: 0.0,
        best_score: -1.0,
    };
    scan.run_together(&design, &Together { limit, judge }, size)
}

/// An answer with an error for each creature.
fn errors(errors: impl IntoIterator<Item = f64>) -> Result<Option<Batch>, Error> {
    let results = errors.into_iter();
    let results = results.map(|error| Ok(Measured { error, records: 1 }));
    Ok(Some(Batch::Scored(results.collect(), Cohort::Hosted)))
}

/// The neuron of a row that has the squash, if one does.
fn place_of(squashes: &[String], squash: &str) -> Option<usize> {
    squashes.iter().position(|name| name == squash)
}

#[test]
fn many_in_a_call_keep_the_best_of_the_whole_scan() {
    let folder = tempfile::tempdir().expect("a folder");
    let scan = Scan {
        most: 2,
        ..simple(row_of(7), folder.path())
    };
    let control = Control::default();
    let (sizes, most_files) = (RefCell::new(vec![]), Cell::new(0));
    let found = judged_together(&scan, &control, 3, None, |creatures| {
        sizes.borrow_mut().push(creatures.len());
        most_files.set(most_files.get().max(count_files(folder.path())));
        // The later the neuron, the better. The last creature of all is the worst.
        errors(
            creatures
                .iter()
                .map(|squashes| match place_of(squashes, "GELU") {
                    Some(at) => 0.5 - at as f64 / 100.0,
                    None => 1.0,
                }),
        )
    });
    let found = found.expect("the scan works");
    // The creature as it is comes with the first call.
    assert_eq!(sizes.into_inner(), [4, 3, 1]);
    assert_eq!((found.tested, found.failed, found.unscored), (7, 0, 0));
    assert!(!found.timed_out && !found.had_enough);
    let best: Vec<_> = found.improvements.iter().map(|one| &*one.uuid).collect();
    assert_eq!(best, ["hidden-6", "hidden-5"]);
    assert!(most_files.get() <= 2);
    assert_eq!(count_files(folder.path()), 2);
    for improvement in &found.improvements {
        let text = fs::read_to_string(&improvement.path).expect("the file is there");
        let written = Creature::from_json(&text).expect("it is valid");
        let score: f64 = (written.tags().get("score").expect("a score"))
            .parse()
            .expect("a number");
        assert!((score - improvement.score).abs() < 1e-12);
        assert_eq!(
            hidden_neurons(&written)
                .iter()
                .filter(|(_, name)| name == "GELU")
                .count(),
            1
        );
    }
    assert_eq!(found.calls.made, 3);
    assert_eq!(found.calls.hosted, 3);
    assert!(found.calls.fell_back.is_empty());
    assert_eq!(control.take_progress(), Some((7, 7)));
}

#[test]
fn many_in_a_call_find_what_one_at_a_time_does() {
    let [one, many] = [(); 2].map(|()| tempfile::tempdir().expect("a folder"));
    let error_of = |squashes: &[String]| {
        let error = |(at, name): (usize, &String)| match name.as_str() {
            "GELU" => 0.1 * (at as f64 - 1.5),
            "Swish" => 0.07 * (at as f64 - 3.0),
            _ => 0.0,
        };
        1.0 + squashes.iter().enumerate().map(error).sum::<f64>()
    };
    let scan = |folder: &TempDir| Scan {
        alternatives: vec!["Swish".to_string(), "TANH".to_string(), "Mish".to_string()],
        outputs: true,
        ..simple(row_of(4), folder.path())
    };
    let alone = judged(&scan(&one), &Control::default(), |creature, _| {
        let squashes = creature.structure().neurons.iter();
        let squashes = squashes.map(|neuron| neuron.squash.clone().unwrap_or_default());
        Ok(Some(error_of(&squashes.collect::<Vec<_>>())))
    });
    let together = judged_together(&scan(&many), &Control::default(), 3, None, |creatures| {
        errors(creatures.iter().map(|squashes| error_of(squashes)))
    });
    let [alone, together] = [alone, together].map(|found| found.expect("the scan works"));
    assert_eq!(
        (alone.tested, alone.failed),
        (together.tested, together.failed)
    );
    let named = |found: &Found| {
        let named = found.improvements.iter();
        let mut named: Vec<_> = named
            .map(|one| (one.uuid.clone(), one.squash.clone(), one.score.to_bits()))
            .collect();
        named.sort_unstable();
        named
    };
    assert!(!named(&alone).is_empty());
    assert!(named(&alone).iter().any(|(_, squash, _)| squash == "Swish"));
    assert_eq!(named(&alone), named(&together));
    let files = |folder: &TempDir| {
        let files = fs::read_dir(folder.path()).expect("the folder is there");
        let mut files: Vec<_> = files
            .map(|file| {
                let path = file.expect("a file").path();
                (
                    path.file_name().map(ToOwned::to_owned),
                    fs::read(&path).expect("it can be read"),
                )
            })
            .collect();
        files.sort_unstable();
        files
    };
    assert_eq!(files(&one), files(&many));
}

#[test]
fn output_neurons_get_their_turn_when_asked() {
    for outputs in [false, true] {
        let folder = tempfile::tempdir().expect("a folder");
        let scan = Scan {
            outputs,
            ..simple(row_of(2), folder.path())
        };
        let found = judged_together(&scan, &Control::default(), 8, None, |creatures| {
            errors(
                creatures
                    .iter()
                    .map(|squashes| match place_of(squashes, "GELU") {
                        Some(2) => 0.5,
                        _ => 1.0,
                    }),
            )
        });
        let found = found.expect("the scan works");
        assert_eq!(found.tested, if outputs { 3 } else { 2 });
        let better: Vec<_> = found.improvements.iter().map(|one| &*one.uuid).collect();
        assert_eq!(better, if outputs { vec!["output-0"] } else { vec![] });
    }
}

#[test]
fn a_change_has_to_beat_the_same_creature_by_the_same_measure() {
    let folder = tempfile::tempdir().expect("a folder");
    let scan = simple(row_of(3), folder.path());
    // The caller's score is from another measure, which finds all of them worse.
    let found = judged_together(&scan, &Control::default(), 2, None, |creatures| {
        errors(
            creatures
                .iter()
                .map(|squashes| match place_of(squashes, "GELU") {
                    Some(1) => 0.5,
                    _ => 0.75,
                }),
        )
    });
    let found = found.expect("the scan works");
    assert_eq!(found.improvements.len(), 1);
    assert_eq!(found.improvements[0].uuid, "hidden-1");
}

#[test]
fn enough_time_and_an_improvement_end_the_scan() {
    for (enough_after, helps, turns) in [
        (Some(Duration::ZERO), true, 2),
        (Some(Duration::ZERO), false, 6),
        (Some(Duration::from_secs(60)), true, 6),
        (None, true, 6),
    ] {
        let folder = tempfile::tempdir().expect("a folder");
        let scan = Scan {
            enough_after,
            alternatives: vec!["Swish".to_string()],
            ..simple(row_of(6), folder.path())
        };
        let error = if helps { 0.5 } else { 1.0 };
        let (control, tried) = (Control::default(), Cell::new(0));
        let found = judged_together(&scan, &control, 2, None, |creatures| {
            errors(creatures.iter().map(|squashes| {
                if place_of(squashes, "GELU").is_some() {
                    tried.set(tried.get() + 1);
                    return error;
                }
                1.0
            }))
        });
        let found = found.expect("the scan works");
        assert_eq!(tried.get(), turns, "{enough_after:?} {helps}");
        assert_eq!(found.had_enough, turns < 6);
        assert!(!found.timed_out);
        // Those that were found still get their alternatives.
        let alternatives = if helps { turns } else { 0 };
        assert_eq!(found.tested, turns + alternatives);

        // One at a time it is the same, and each neuron has its alternatives at once.
        let folder = tempfile::tempdir().expect("a folder");
        let scan = Scan {
            folder: folder.path().to_path_buf(),
            ..scan
        };
        let found = judged(&scan, &Control::default(), |creature, _| {
            let squash = hidden_neurons(creature);
            let helps = helps && squash.iter().any(|(_, name)| name == "GELU");
            Ok(Some(if helps { 0.5 } else { 1.0 }))
        });
        let found = found.expect("the scan works");
        assert_eq!(found.had_enough, turns < 6);
        assert_eq!(found.improvements.is_empty(), !helps);
    }
}

#[test]
fn a_call_that_takes_too_long_ends_the_scan_and_keeps_what_is_found() {
    let folder = tempfile::tempdir().expect("a folder");
    let (control, calls) = (Control::default(), Cell::new(0));
    let scan = simple(row_of(6), folder.path());
    let limit = Some(Duration::from_secs(60));
    let found = judged_together(&scan, &control, 2, limit, |creatures| {
        calls.set(calls.get() + 1);
        if calls.get() == 2 {
            return Ok(Some(Batch::Late));
        }
        let of = |squashes: &Vec<String>| place_of(squashes, "GELU").map_or(1.0, |_| 0.5);
        errors(creatures.iter().map(of))
    });
    let found = found.expect("that is no mistake");
    assert_eq!((found.tested, found.failed, found.unscored), (2, 0, 2));
    assert!(found.timed_out);
    assert_eq!(found.improvements.len(), 2);
    assert_eq!(count_files(folder.path()), 2);
    assert_eq!(calls.get(), 2, "nothing starts after that");
    assert_eq!(found.calls.made, 2);
}

#[test]
fn no_call_starts_that_would_end_too_late() {
    let folder = tempfile::tempdir().expect("a folder");
    let scan = Scan {
        time: Duration::from_millis(250),
        ..simple(row_of(6), folder.path())
    };
    let control = Control::default();
    let slow = |creatures: &[Vec<String>]| {
        std::thread::sleep(Duration::from_millis(150));
        let of = |squashes: &Vec<String>| place_of(squashes, "GELU").map_or(1.0, |_| 0.5);
        errors(creatures.iter().map(of))
    };
    let found = judged_together(&scan, &control, 3, None, slow).expect("the scan works");
    assert!(found.timed_out);
    assert_eq!((found.calls.made, found.tested), (1, 3));
    assert_eq!(found.improvements.len(), 3);

    // The first call is made whatever there is of time, for nothing is known of it.
    let scan = Scan {
        time: Duration::from_millis(50),
        folder: folder.path().join("other"),
        ..scan
    };
    let found = judged_together(&scan, &control, 6, None, slow).expect("the scan works");
    assert_eq!((found.calls.made, found.tested), (1, 6));
    assert!(!found.timed_out, "every neuron had its turn");
}

#[test]
fn a_refused_creature_is_counted_and_a_broken_scorer_ends_the_scan() {
    let folder = tempfile::tempdir().expect("a folder");
    let scan = simple(row_of(4), folder.path());
    let found = judged_together(&scan, &Control::default(), 9, None, |creatures| {
        let results = creatures
            .iter()
            .map(|squashes| match place_of(squashes, "GELU") {
                Some(1) => Err("compile: it is broken".to_string()),
                Some(2) => Ok(Measured {
                    error: f64::NAN,
                    records: 1,
                }),
                Some(_) => Ok(Measured {
                    error: 0.5,
                    records: 1,
                }),
                None => Err("the creature as it is, too".to_string()),
            });
        let fell_back = Cohort::FellBack("too few".to_string());
        Ok(Some(Batch::Scored(results.collect(), fell_back)))
    });
    let found = found.expect("the scan goes on");
    assert_eq!((found.tested, found.failed), (3, 1));
    assert_eq!(found.failures[0].uuid, "hidden-1");
    let cause = found.failures[0].cause.to_string();
    assert!(cause.contains("it is broken"), "{cause}");
    assert_eq!(found.improvements.len(), 2);
    assert_eq!(found.calls.hosted, 0);
    assert_eq!(found.calls.fell_back, [("too few".to_string(), 1)]);

    let broken = judged_together(&scan, &Control::default(), 2, None, |_| {
        Err(Error::Analysis("no data".to_string()))
    });
    let cause = broken.expect_err("nothing can be scored").to_string();
    assert_eq!(cause, "no data");
}

#[test]
fn a_stop_ends_a_scan_with_many_in_a_call() {
    let folder = tempfile::tempdir().expect("a folder");
    let (control, calls) = (Control::default(), Cell::new(0));
    let scan = simple(row_of(4), folder.path());
    let stopped = judged_together(&scan, &control, 2, None, |creatures| {
        calls.set(calls.get() + 1);
        if calls.get() == 2 {
            control.stop("the test is over");
            return Ok(None);
        }
        let of = |squashes: &Vec<String>| place_of(squashes, "GELU").map_or(1.0, |_| 0.5);
        errors(creatures.iter().map(of))
    });
    let cause = stopped.expect_err("a stop is an error").to_string();
    assert!(cause.contains("the test is over"), "{cause}");
    assert_eq!(count_files(folder.path()), 2, "the files stay");
}

#[test]
fn neurons_that_may_not_change_are_not_in_a_call() {
    let folder = tempfile::tempdir().expect("a folder");
    let mut creature = row_of(3);
    creature
        .set_neuron_frozen("hidden-1", true)
        .expect("there is such a neuron");
    let control = Control::default();
    let scan = simple(creature, folder.path());
    let found = judged_together(&scan, &control, 1, None, |creatures| {
        let of = |squashes: &Vec<String>| place_of(squashes, "GELU").map_or(1.0, |_| 0.5);
        errors(creatures.iter().map(of))
    });
    let found = found.expect("the scan works");
    assert_eq!((found.tested, found.calls.made), (2, 2), "no call is empty");
    let about = "Neuron hidden-1 cannot adopt GELU: ";
    assert!(said(&control).iter().any(|line| line.starts_with(about)));
}

fn known(squashes: &[(&str, &str)]) -> Vec<(String, String)> {
    let squashes = squashes.iter();
    squashes
        .map(|(uuid, squash)| (uuid.to_string(), squash.to_string()))
        .collect()
}

#[test]
fn knowledge_of_other_neurons_goes_and_the_hive_learns() {
    let creature = row_of(3);
    let neurons = hidden_neurons(&creature);
    assert_eq!(neurons[2], ("hidden-2".to_string(), "TANH".to_string()));
    let mut local = known(&[("gone", "GELU"), ("hidden-0", "Swish")]);
    let mut hive = known(&[("hidden-1", ""), ("gone", "ELU"), ("hidden-0", "Mish")]);
    let log = clean(&neurons, &mut local, &mut hive);
    assert_eq!(local, known(&[("hidden-0", "Swish")]));
    let cleaned = [
        ("hidden-1", "TANH"),
        ("hidden-0", "Mish"),
        ("hidden-2", "TANH"),
    ];
    assert_eq!(hive, known(&cleaned));
    let lines: Vec<_> = log.lines.iter().map(|line| line.text.as_str()).collect();
    assert_eq!(
        lines,
        [
            "Removing invalid hive knowledge for gone: not found in the creature.",
            "No hive knowledge for hidden-1 with squash TANH, adding.",
            "No hive knowledge for hidden-2 with squash TANH, adding.",
        ]
    );
    assert_eq!(to_test(&creature, &hive), known(&[("hidden-0", "Mish")]));
}

#[test]
fn a_neuron_that_keeps_its_squash_needs_no_test() {
    let mut creature = row_of(4);
    for (uuid, squash) in [("hidden-1", "ReLU"), ("hidden-3", "ReLU")] {
        creature.substitute_squash(uuid, squash).expect("it may");
    }
    creature.set_neuron_frozen("hidden-0", true).expect("one");
    let best = known(&[
        ("hidden-0", "GELU"), // It is frozen.
        ("hidden-1", "RELU"), // Another name for the same.
        ("hidden-2", ""),     // Not known.
        ("hidden-3", "Mish"),
    ]);
    assert_eq!(to_test(&creature, &best), known(&[("hidden-3", "Mish")]));

    let control = Control::default();
    let design = Design {
        evaluator: &Judge(|_: &Creature, _: &mut dyn FnMut() -> bool| Ok(Some(0.5))),
        control: &control,
        cost_of_growth: 0.0,
        best_score: -1.0,
    };
    let changes = best.iter().filter(|(_, squash)| !squash.is_empty());
    let changes = changes.map(|(uuid, squash)| (&**uuid, &**squash));
    let (changed, _) = design.change(&creature, changes).expect("it works");
    let squashes = hidden_neurons(&changed)
        .into_iter()
        .map(|(_, squash)| squash);
    assert_eq!(
        squashes.collect::<Vec<_>>(),
        ["TANH", "ReLU", "TANH", "Mish"]
    );
}

#[test]
fn a_neuron_that_leaves_if_only_past_a_frozen_synapse_keeps_it() {
    let text = r#"{"input":3,"output":1,"forwardOnly":true,"neurons":[
        {"type":"hidden","uuid":"choice","bias":0,"squash":"IF"},
        {"type":"output","uuid":"output-0","bias":0,"squash":"IDENTITY"}],"synapses":[
        {"fromUUID":"input-0","toUUID":"choice","weight":1,"type":"condition","frozen":true},
        {"fromUUID":"input-1","toUUID":"choice","weight":1,"type":"positive"},
        {"fromUUID":"input-2","toUUID":"choice","weight":1,"type":"negative"},
        {"fromUUID":"choice","toUUID":"output-0","weight":1}]}"#;
    let best = known(&[("choice", "TANH")]);
    let frozen = Creature::from_json(text).expect("it is valid");
    assert_eq!(to_test(&frozen, &best), known(&[]));
    let free = Creature::from_json(&text.replace(r#","frozen":true"#, "")).expect("it is valid");
    assert_eq!(to_test(&free, &best), best);
}
