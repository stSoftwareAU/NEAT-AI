use std::cell::Cell;
use std::env::temp_dir;

use tempfile::TempDir;

use super::*;
use crate::options::{Racing, Value};

/// The program that stands in for the scorer, which `env` tells what to do.
fn options(env: &[(&str, &str)]) -> RustScorer {
    let env = env.iter();
    RustScorer {
        enabled: true,
        binary_path: concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../test/fixtures/scorer/rust_scorer.sh"
        )
        .to_string(),
        timeout_ms: 0,
        env: env
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect(),
        batch: true,
    }
}

fn task(cost: CostKind) -> Task<'static> {
    Task {
        data: Path::new("/data"),
        cost,
        output_weights: None,
    }
}

/// What the stand-in answers about the creatures with these names.
fn score(
    options: &RustScorer,
    names: &[&str],
    race: Option<&mut Race>,
) -> Result<Option<Vec<Measured>>, Error> {
    let task = task(CostKind::Mse);
    let program = Program::find(options, task).expect("a program");
    let creatures: Vec<_> = names.iter().map(|&name| (name, "{}".to_string())).collect();
    program.score(&creatures, task, race, &temp_dir(), &|| true)
}

fn log() -> (TempDir, PathBuf) {
    let folder = tempfile::tempdir().expect("a folder");
    let log = folder.path().join("log");
    (folder, log)
}

#[test]
fn each_creature_gets_its_own_result() {
    let options = options(&[("FAKE_ERRORS", "b=0.25 a=3"), ("FAKE_RECORDS", "10")]);
    let results = score(&options, &["b", "a", "c"], None);
    let expected = [0.25, 3.0, 0.5].map(|error| Measured { error, records: 10 });
    assert_eq!(results, Ok(Some(expected.to_vec())));
}

#[test]
fn the_program_is_told_what_to_score_and_how() {
    let (_folder, log) = log();
    let options = options(&[("FAKE_LOG", log.to_str().expect("text"))]);
    let weights = [0.1, 2.0];
    let task = Task {
        output_weights: Some(&weights),
        ..task(CostKind::Rmse)
    };
    let program = Program::find(&options, task).expect("a program");
    let temporary = tempfile::tempdir().expect("a folder");
    let creatures = [("a", r#"{"input":1}"#.to_string())];
    let results = program.score(&creatures, task, None, temporary.path(), &|| true);
    assert!(results.is_ok_and(|results| results.is_some()));

    let said = fs::read_to_string(log).expect("a log");
    let start = format!(
        "--cost RMSE --output-weights 0.1,2 {}/{FOLDER}",
        temporary.path().display()
    );
    assert!(said.starts_with(&start), "{said}");
    assert!(said.ends_with(" /data\n"), "{said}");
    let left = fs::read_dir(temporary.path()).expect("a folder").count();
    assert_eq!(left, 0, "the creatures are not left behind");
}

#[test]
fn a_race_ends_early_for_those_who_cannot_win() {
    let (_folder, log) = log();
    let options = options(&[
        ("FAKE_ERRORS", "a=0.05 b=0.9 c=0.06 d=0.95"),
        ("FAKE_RECORDS", "1000"),
        ("FAKE_LOG", log.to_str().expect("text")),
    ]);
    let mut racing = Racing::read(&Value::Undefined).expect("the usual options");
    racing.enabled = true;
    let mut race = Race::new(&racing, [], 1000, 2);
    let results = score(&options, &["a", "b", "c", "d"], Some(&mut race));
    let results = results.expect("an answer").expect("not stopped");
    let records: Vec<_> = results.iter().map(|result| result.records).collect();
    assert_eq!(records, [1000, 500, 1000, 500]);
    assert!(race.has_abandoned("b") && race.has_abandoned("d"));

    let mut race = Race::new(&racing, ["b", "d"], 1000, 2);
    score(&options, &["a", "b", "c", "d"], Some(&mut race)).expect("an answer");
    let said = fs::read_to_string(log).expect("a log");
    let verdicts: Vec<_> = said.lines().filter(|line| line.starts_with('{')).collect();
    let expected = [
        r#"{"verdict":"abort","creatures":[1,3]}"#,
        r#"{"verdict":"continue"}"#,
    ];
    assert_eq!(verdicts, expected);
}

#[test]
fn a_line_about_the_race_has_to_make_sense() {
    let racing = Racing::read(&Value::Undefined).expect("the usual options");
    let mut race = Race::new(&racing, [], 1000, 2);
    let mut verdict = |line: &str| verdict(&mut race, line);
    assert_eq!(verdict("{\"a\":{}}"), Ok(None), "a part of the results");
    let continued = Ok(Some(r#"{"verdict":"continue"}"#.to_string()));
    let line = |partial: &str| format!(r#"{{"racing":"chunk","chunk":1,"partials":[{partial}]}}"#);
    assert_eq!(verdict(&line("")), continued);
    let endless = r#"{"index":0,"key":"a","partialError":null,"recordsScored":1}"#;
    assert_eq!(verdict(&line(endless)), continued);
    for wrong in [
        r#"{"racing":"#.to_string(),
        r#"{"racing":"lap","partials":[]}"#.to_string(),
        r#"{"racing":"chunk"}"#.to_string(),
        line("1"),
        line(r#"{"index":-1,"key":"a","partialError":1,"recordsScored":1}"#),
        line(r#"{"index":0.5,"key":"a","partialError":1,"recordsScored":1}"#),
        line(r#"{"index":0,"partialError":1,"recordsScored":1}"#),
        line(r#"{"index":0,"key":"a","partialError":"1","recordsScored":1}"#),
        line(r#"{"index":0,"key":"a","partialError":1}"#),
    ] {
        let refused = verdict(&wrong).expect_err(&wrong);
        assert_eq!(
            refused.to_string(),
            format!("the scorer's race cannot be followed: {wrong}")
        );
    }
}

#[test]
fn a_program_that_fails_says_why() {
    let options = options(&[("FAKE_CRASH", "creature 'x/a.json' is broken")]);
    let failed = score(&options, &["a", "b"], None).expect_err("a result");
    let expected = Error::Scorer {
        why: ScorerFault::Failed,
        message: "the scorer failed (exit status: 3) for 2 creature(s) with the training data \
                  in /data"
            .to_string(),
        exit_code: Some(3),
        complaint: "creature 'x/a.json' is broken\n".to_string(),
    };
    assert_eq!(failed, expected);
}

#[test]
fn a_program_that_takes_too_long_is_ended() {
    let mut options = options(&[("FAKE_PAUSE", "60")]);
    options.timeout_ms = 300;
    let from = Instant::now();
    let failed = score(&options, &["a"], None).expect_err("a result");
    assert!(from.elapsed() < Duration::from_secs(30));
    let failed = failed.to_string();
    assert!(failed.ends_with("took longer than 300 ms"), "{failed}");
}

#[test]
fn a_program_ends_when_nobody_wants_its_answer() {
    let options = options(&[("FAKE_PAUSE", "60")]);
    let task = task(CostKind::Mse);
    let program = Program::find(&options, task).expect("a program");
    let looks = Cell::new(0);
    let go_on = || {
        looks.set(looks.get() + 1);
        looks.get() < 3
    };
    let creatures = [("a", "{}".to_string())];
    let stopped = program.score(&creatures, task, None, &temp_dir(), &go_on);
    assert_eq!(stopped, Ok(None));
}

#[test]
fn a_folder_that_takes_no_creatures_is_named() {
    let options = options(&[]);
    let task = task(CostKind::Mse);
    let program = Program::find(&options, task).expect("a program");
    let nowhere = Path::new("/nowhere/at/all");
    let failed = program.score(&[], task, None, nowhere, &|| true);
    let failed = failed.expect_err("a result").to_string();
    let start = "cannot make a folder for the creatures in /nowhere/at/all: ";
    assert!(failed.starts_with(start), "{failed}");
}

#[test]
fn an_answer_has_to_be_about_each_creature_and_no_other() {
    let good = r#""error":0.5,"recordCount":4"#;
    for (answer, expected) in [
        ("nonsense", "the scorer's answer is not JSON: "),
        ("[]", "the scorer's answer is not a JSON object"),
        ("null", "the scorer's answer is not a JSON object"),
        (r#"{"b":{}}"#, "the scorer has no result for: a, c"),
        (
            r#"{"a":{},"b":{},"c":{},"d":{},"e":{}}"#,
            "the scorer has results for creatures it was not asked about: d, e",
        ),
        (
            r#"{"a":[],"b":{},"c":{}}"#,
            "the scorer's result for a cannot be used: []",
        ),
        (
            &format!(r#"{{"a":{{{good}}},"b":{{"recordCount":4}},"c":{{}}}}"#),
            r#"the scorer's result for b cannot be used: {"recordCount":4}"#,
        ),
    ] {
        let refused = results(answer, &["a", "b", "c"]).expect_err(answer);
        assert!(refused.starts_with(expected), "{refused}");
    }
    for wrong in [
        r#""error":null,"recordCount":4"#,
        r#""error":"1","recordCount":4"#,
        r#""error":1"#,
        r#""error":1,"recordCount":-1"#,
        r#""error":1,"recordCount":1.5"#,
    ] {
        let answer = format!(r#"{{"a":{{{wrong}}}}}"#);
        assert!(results(&answer, &["a"]).is_err(), "{wrong}");
    }
    let answer = format!(r#"{{"a":{{{good},"more":true}}}}"#);
    let expected = Measured {
        error: 0.5,
        records: 4,
    };
    assert_eq!(results(&answer, &["a"]), Ok(vec![expected]));
}

#[test]
fn an_answer_that_cannot_be_used_is_not_a_failed_call() {
    let options = options(&[("FAKE_ANSWER", "nonsense")]);
    let failed = score(&options, &["a"], None).expect_err("a result");
    let Error::Scorer { why, exit_code, .. } = failed else {
        panic!("{failed}");
    };
    assert_eq!((why, exit_code), (ScorerFault::Answer, None));
}

#[test]
fn a_program_is_used_only_for_what_it_knows() {
    let weights = [1.0];
    let weighted = Task {
        output_weights: Some(&weights),
        ..task(CostKind::Mse)
    };
    let (mse, mae) = (task(CostKind::Mse), task(CostKind::Mae));
    let old = options(&[("FAKE_HELP", "--costly --race-stdio-later")]);
    let path = &old.binary_path;
    let program = Program::find(&old, mse).expect("a program");
    assert!(!program.takes_loops());
    let lacks = |option: &str| format!("the scorer at {path} has no {option}");
    assert_eq!(program.cannot_race(), Some(lacks("--race-stdio")));
    assert_eq!(Program::find(&old, mae).err(), Some(lacks("--cost")));
    let refused = Program::find(&old, weighted).err();
    assert_eq!(refused, Some(lacks("--output-weights")));

    let new = options(&[]);
    for task in [mse, mae, weighted] {
        let program = Program::find(&new, task).expect("a program");
        assert_eq!(program.cannot_race(), None);
        assert!(program.takes_loops());
    }
}

#[test]
fn a_program_that_is_not_there_is_named() {
    let missing = RustScorer {
        binary_path: "/nowhere/rust_scorer".to_string(),
        ..options(&[])
    };
    let refused = Program::find(&missing, task(CostKind::Mse)).expect_err("a program");
    let start = "cannot start the scorer /nowhere/rust_scorer: ";
    assert!(refused.starts_with(start), "{refused}");
}

#[test]
fn a_signal_counts_as_in_a_shell() {
    use std::os::unix::process::ExitStatusExt;
    assert_eq!(exit_code(ExitStatus::from_raw(11)), Some(139));
    assert_eq!(exit_code(ExitStatus::from_raw(2 << 8)), Some(2));
}

/// What the stand-in answers about `count` creatures that are nearly the same.
fn score_cohort(env: &[(&str, &str)], count: usize) -> Result<Option<Batch>, Error> {
    let task = task(CostKind::Mse);
    let program = Program::find(&options(env), task).expect("a program");
    let creatures = (0..count).map(|_| "{}".to_string());
    program.score_cohort(creatures, task, &temp_dir(), &|| true)
}

const COHORT_HELP: (&str, &str) = ("FAKE_HELP", "--cost <NAME> --cohort");

#[test]
fn a_cohort_keeps_its_order_and_says_how_it_went() {
    let (_folder, log) = log();
    let env = [
        COHORT_HELP,
        ("FAKE_ERRORS", "10=0.25 2=3"),
        ("FAKE_LOG", log.to_str().expect("text")),
        ("FAKE_COHORT", "hosted 12 creatures"),
    ];
    let batch = score_cohort(&env, 12).expect("an answer");
    let Some(Batch::Scored(results, Cohort::Hosted)) = batch else {
        panic!("{batch:?}");
    };
    let errors: Vec<_> = results
        .into_iter()
        .map(|result| result.expect("a result").error)
        .collect();
    let mut expected = [0.5; 12];
    (expected[10], expected[2]) = (0.25, 3.0);
    assert_eq!(errors, expected);
    let said = fs::read_to_string(log).expect("a log");
    assert!(said.starts_with("--cost MSE --cohort /"), "{said}");
}

#[test]
fn a_cohort_says_why_it_fell_back() {
    let env = [
        COHORT_HELP,
        ("FAKE_COHORT", "fallback to directory mode: too few"),
    ];
    let batch = score_cohort(&env, 1).expect("an answer");
    let Some(Batch::Scored(_, Cohort::FellBack(why))) = batch else {
        panic!("{batch:?}");
    };
    assert_eq!(why, "too few");

    // An older program is not asked for what it does not know.
    let env = [("FAKE_COHORT", "hosted 1 creature")];
    let batch = score_cohort(&env, 1).expect("an answer");
    assert!(
        matches!(batch, Some(Batch::Scored(_, Cohort::Unreported))),
        "{batch:?}"
    );
}

#[test]
fn a_refused_creature_leaves_the_others_their_results() {
    let batch = score_cohort(&[("FAKE_REFUSED", "1")], 3).expect("an answer");
    let Some(Batch::Scored(results, _)) = batch else {
        panic!("{batch:?}");
    };
    assert!(results[0].is_ok() && results[2].is_ok());
    assert_eq!(results[1], Err("compile: it is broken".to_string()));

    // That is an end with the same status, but without an answer.
    let crashed = score_cohort(&[("FAKE_CRASH", "no data")], 3);
    let Err(Error::Scorer { complaint, .. }) = crashed else {
        panic!("{crashed:?}");
    };
    assert!(complaint.contains("no data"), "{complaint}");
}

#[test]
fn a_cohort_that_takes_too_long_has_no_results() {
    let mut options = options(&[("FAKE_PAUSE", "30")]);
    options.timeout_ms = 100;
    let task = task(CostKind::Mse);
    let program = Program::find(&options, task).expect("a program");
    let one = || std::iter::once("{}".to_string());
    let late = program.score_cohort(one(), task, &temp_dir(), &|| true);
    assert!(matches!(late, Ok(Some(Batch::Late))), "{late:?}");
    let stopped = program.score_cohort(one(), task, &temp_dir(), &|| false);
    assert!(matches!(stopped, Ok(None)), "{stopped:?}");
}

#[test]
fn no_creatures_need_no_call() {
    let batch = score_cohort(&[("FAKE_CRASH", "it was called")], 0);
    assert!(
        matches!(&batch, Ok(Some(Batch::Scored(none, _))) if none.is_empty()),
        "{batch:?}"
    );
}
