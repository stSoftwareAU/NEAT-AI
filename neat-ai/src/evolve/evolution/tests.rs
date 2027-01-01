use std::path::{Path, PathBuf};
use std::time::Instant;

use neat_core::{JsonValue, MutationOperator, find_bin_files, read_training_dir};
use tempfile::TempDir;

use super::*;
use crate::discovery::search::now;
use crate::evolve::events::Happening;
use crate::evolve::judge::Ask;
use crate::evolve::recorded;
use crate::evolve::run::Cut;

const LONG: Duration = Duration::from_secs(60);

/// The recorded run with some more options, given as JSON.
fn asked(data: &Path, more: &str) -> (Setup, Creature) {
    let recorded::Input { options, creature } = recorded::input(data);
    let mut options = options.as_object().unwrap().clone();
    let more = JsonValue::parse(more).unwrap();
    for (name, value) in more.as_object().unwrap().iter() {
        options.insert(name, value.clone());
    }
    let setup = Setup {
        options: Value::from_json(&JsonValue::Object(options)),
        host: recorded::host(),
        judge: Judge::Data(data.to_path_buf()),
        operators: Operators::usual(),
        dna: Vec::new(),
        gpu: Gpu::Missing("none in a test".to_owned()),
        start: now(),
        colours: Colours(false),
        creatures: Ok(Vec::new()),
    };
    (setup, Creature::from_json(&creature).unwrap())
}

fn started(data: &Path, more: &str) -> Evolution {
    let (setup, first) = asked(data, more);
    Evolution::start(setup, first, Vec::new()).unwrap()
}

/// Why it does not start.
fn refusal(data: &Path, more: &str) -> Error {
    let (setup, first) = asked(data, more);
    Evolution::start(setup, first, Vec::new()).unwrap_err()
}

/// Reads a run to its end.
fn read(evolution: &Evolution) -> (Vec<Note>, Ended) {
    let since = Instant::now();
    let mut all = Vec::new();
    while since.elapsed() < LONG {
        let (notes, ended) = evolution.next(LONG, None);
        all.extend(notes);
        if let Some(ended) = ended {
            return (all, ended);
        }
    }
    panic!("it does not end: {all:?}")
}

fn generations(notes: &[Note]) -> Vec<u32> {
    let of = |note: &Note| match note {
        Note::Event(event) => match &event.what {
            Happening::GenerationComplete(generation) => Some(generation.generation),
            _ => None,
        },
        Note::Line(_) | Note::Ask(_) => None,
    };
    notes.iter().filter_map(of).collect()
}

#[test]
fn a_run_is_read_to_its_end() {
    let data = TempDir::new().unwrap();
    let evolution = started(data.path(), r#"{"iterations": 3}"#);
    let (notes, ended) = read(&evolution);
    assert_eq!(generations(&notes), [1, 2, 3]);
    let outcome = ended.result.unwrap();
    assert_eq!(outcome.generation, 3);
    let (best, score) = ended.best.unwrap();
    assert_eq!(score, outcome.score);
    assert_eq!(best.structure().output, 2);

    // Nobody is told twice, or has to wait for what does not come any more.
    let since = Instant::now();
    let (notes, ended) = evolution.next(LONG, None);
    assert!(notes.is_empty() && ended.is_none());
    assert!(since.elapsed() < LONG / 2);
}

#[test]
fn a_seed_gives_the_same_run_again() {
    let best = |seed: u32| {
        let data = TempDir::new().unwrap();
        let more = format!(r#"{{"iterations": 3, "seed": {seed}}}"#);
        let (_, ended) = read(&started(data.path(), &more));
        let (best, score) = ended.best.unwrap();
        (best.to_json().unwrap(), score)
    };
    let first = best(7);
    assert_eq!(best(7), first);
    assert_ne!(best(8), first);
}

#[test]
fn a_run_ends_when_it_is_asked_to() {
    let data = TempDir::new().unwrap();
    let evolution = started(data.path(), r#"{"iterations": 1000000}"#);
    while generations(&evolution.next(LONG, None).0).is_empty() {}
    evolution.stop();
    let (_, ended) = read(&evolution);
    assert!(ended.result.unwrap().generation < 1_000_000);
    assert!(ended.best.is_some());
}

#[test]
fn a_run_that_fails_still_has_its_best_creature() {
    let data = TempDir::new().unwrap();
    let evolution = started(data.path(), r#"{"iterations": 1000000}"#);
    while generations(&evolution.next(LONG, None).0).is_empty() {}
    std::fs::remove_dir_all(data.path()).unwrap();
    std::fs::write(data.path(), "").unwrap();
    let (_, ended) = read(&evolution);
    let failure = ended.result.unwrap_err();
    // Which one depends on whether the folder or a file in it was read next.
    assert!(
        matches!(
            &failure,
            Failure::Error(Error::Data { .. } | Error::File { .. })
        ),
        "{failure:?}"
    );
    assert!(ended.best.is_some());
    std::fs::remove_file(data.path()).unwrap();
}

#[test]
fn what_was_changed_in_the_options_is_told() {
    let data = TempDir::new().unwrap();
    let cap = r#"{"maxMemoryMB": 100, "estimatedMemoryPerWorkerMB": 60}"#;
    let more = format!(r#"{{"threads": 4, "workerThreadCap": {cap}}}"#);
    let evolution = started(data.path(), &more);
    let [warning] = evolution.warnings() else {
        panic!("{:?}", evolution.warnings())
    };
    assert!(warning.contains("capped from 4 to 1"), "{warning}");
    read(&evolution);

    let (setup, first) = asked(data.path(), &more);
    let mut notes = Vec::new();
    evolve(setup, first, Vec::new(), |note| notes.push(note)).unwrap();
    let Some(Note::Line(told)) = notes.first() else {
        panic!("{notes:?}")
    };
    assert_eq!((told.level, &told.text), (Level::Warn, warning));
}

#[test]
fn a_run_that_cannot_go_well_does_not_start() {
    let data = TempDir::new().unwrap();
    let refusal = |more| refusal(data.path(), more);
    let is_option = |error| matches!(error, Error::Option { .. });
    assert!(is_option(refusal(r#"{"populationSize": "many"}"#)));

    let weights = refusal(r#"{"outputWeights": [1, 1, 1], "costName": "MSE"}"#);
    assert!(
        weights.to_string().starts_with("outputWeights: "),
        "{weights}"
    );
    assert!(is_option(weights));

    let trained = refusal(r#"{"trainPerGen": 2, "costName": "HINGE"}"#);
    let Error::Training(message) = trained else {
        panic!("{trained:?}")
    };
    assert!(message.starts_with("trainPerGen is 2, "), "{message}");
    assert!(message.contains("set trainPerGen: 0"), "{message}");

    let (setup, first) = asked(data.path(), "{}");
    let judge = Judge::Data(data.path().join("nowhere"));
    let missing = Evolution::start(Setup { judge, ..setup }, first, Vec::new());
    assert!(matches!(missing.unwrap_err(), Error::Data { .. }));
}

/// GRQ #5815. The test runs itself again, in a process that is refused every thread.
#[test]
fn a_run_that_gets_no_thread_does_not_start() {
    // 2^60 bytes of stack are more than a process can address, so also a system that
    // promises more memory than it has refuses such a thread.
    let (name, bytes) = ("RUST_MIN_STACK", (1_u64 << 60).to_string());
    if std::env::var(name).is_ok_and(|set| set == bytes) {
        let data = TempDir::new().unwrap();
        let refused = refusal(data.path(), "{}");
        assert!(matches!(refused, Error::Threads(_)), "{refused:?}");
        let said = refused.to_string();
        assert!(said.starts_with("a run gets no thread: "), "{said}");
        return;
    }
    let this = std::thread::current().name().unwrap().to_owned();
    // With one test at a time the test itself needs no thread.
    let again = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &this, "--test-threads=1"])
        .env(name, bytes)
        .output()
        .unwrap();
    let said = String::from_utf8_lossy(&again.stdout);
    assert!(again.status.success(), "{said}");
    assert!(said.contains("1 passed"), "{said}");
}

/// The recorded run, on its records in memory.
fn in_memory(more: &str) -> (Setup, Creature, Vec<TrainingRecord>) {
    let data = TempDir::new().unwrap();
    let (setup, first) = asked(data.path(), more);
    let of = first.structure();
    let config = TrainingDataConfig::new(of.input, of.output);
    let records = read_training_dir(data.path(), &config).unwrap();
    let judge = Judge::Records(records.clone());
    (Setup { judge, ..setup }, first, records)
}

/// The files that a run on records in memory has written, if it has that `first` one.
fn files_of(first: &TrainingRecord) -> Vec<PathBuf> {
    let numbers = first.inputs.iter().chain(&first.outputs);
    let first: Vec<_> = numbers.flat_map(|number| number.to_le_bytes()).collect();
    let folders = std::fs::read_dir(std::env::temp_dir()).unwrap();
    folders
        .map(|folder| folder.unwrap().path())
        .filter(|folder| folder.to_string_lossy().contains("neat-ai-records-"))
        .filter(|folder| {
            std::fs::read(folder.join("0.bin")).is_ok_and(|bytes| bytes.starts_with(&first))
        })
        .flat_map(|folder| find_bin_files(&folder).unwrap())
        .collect()
}

#[test]
fn records_in_memory_give_the_run_that_their_files_give() {
    let more = r#"{"iterations": 3, "seed": 7}"#;
    let best = |ended: Ended| ended.best.unwrap().0.to_json().unwrap();
    let data = TempDir::new().unwrap();
    let (_, from_files) = read(&started(data.path(), more));
    let (setup, first, _) = in_memory(more);
    let mut notes = Vec::new();
    let from_memory = evolve(setup, first, Vec::new(), |note| notes.push(note)).unwrap();
    assert_eq!(generations(&notes), [1, 2, 3]);
    assert_eq!(best(from_memory), best(from_files));
}

#[test]
fn records_in_memory_are_in_files_while_the_run_goes_on() {
    let more = r#"{"iterations": 1000000, "dataSetPartitionBreak": 3}"#;
    let (setup, first, mut records) = in_memory(more);
    // No other run has this one.
    records[0].inputs[0] = 0.123_456;
    let judge = Judge::Records(records.clone());
    let evolution = Evolution::start(Setup { judge, ..setup }, first, Vec::new()).unwrap();
    assert_eq!(files_of(&records[0]).len(), records.len().div_ceil(3));
    evolution.stop();
    let (_, ended) = read(&evolution);
    assert!(ended.result.is_ok());
    assert!(
        files_of(&records[0]).is_empty(),
        "the folder is still there"
    );
}

#[test]
fn records_that_do_not_fit_the_creature_are_refused() {
    let refusal = |records| {
        let (setup, first, _) = in_memory("{}");
        let judge = Judge::Records(records);
        let refused = evolve(Setup { judge, ..setup }, first, Vec::new(), |_| ());
        refused.unwrap_err().to_string()
    };
    let (_, _, mut records) = in_memory("{}");
    records[1].inputs.push(0.0);
    let message = refusal(records);
    assert!(message.contains("record 1 has "), "{message}");
    let message = refusal(Vec::new());
    assert!(message.contains("no records"), "{message}");
}

#[test]
fn who_waits_for_the_end_cannot_score() {
    for judge in [Judge::Caller, Judge::Episodes(Player::Caller)] {
        let (setup, first, _) = in_memory("{}");
        let refused = evolve(Setup { judge, ..setup }, first, Vec::new(), |_| ());
        let message = refused.unwrap_err().to_string();
        assert!(
            message.contains("nobody would score the creatures"),
            "{message}"
        );
    }
}

#[test]
fn only_a_run_that_trains_needs_a_cost_that_the_trainer_knows() {
    assert_eq!(training_refusal(0, "HINGE"), None);
    assert_eq!(training_refusal(3, "MSE"), None);
    assert!(training_refusal(3, "HINGE").is_some());
}

/// Starts a run of which the caller scores the creatures. It wants the sum of the
/// weights to be large.
fn asking(more: &str) -> Evolution {
    let data = TempDir::new().unwrap();
    let (setup, first) = asked(data.path(), more);
    let judge = Judge::Caller;
    Evolution::start(Setup { judge, ..setup }, first, Vec::new()).unwrap()
}

fn error_of(creature: &Creature) -> f64 {
    let synapses = creature.structure().synapses.iter();
    (-synapses.map(|synapse| synapse.weight).sum::<f64>()).exp()
}

/// Reads on until it asks for scores, or ends.
fn next_ask(evolution: &Evolution, all: &mut Vec<Note>) -> Result<Ask, Box<Ended>> {
    let since = Instant::now();
    while since.elapsed() < LONG {
        let (notes, ended) = evolution.next(LONG, None);
        let ask = notes.iter().find_map(|note| match note {
            Note::Ask(ask) => Some(ask.clone()),
            _ => None,
        });
        all.extend(notes);
        if let Some(ended) = ended {
            return Err(Box::new(ended));
        }
        if let Some(ask) = ask {
            return Ok(ask);
        }
    }
    panic!("it says nothing more: {all:?}")
}

fn judge(ask: &Ask) -> Vec<Verdict> {
    let verdict = |(uuid, creature): &(Arc<str>, Arc<Creature>)| Verdict {
        error: error_of(creature),
        tags: vec![("seen".to_owned(), uuid.to_string())],
        ..Verdict::default()
    };
    ask.creatures.iter().map(verdict).collect()
}

#[test]
fn the_caller_scores_the_creatures_of_a_run_without_data() {
    let evolution = asking(r#"{"iterations": 5, "trainPerGen": 2, "seed": 3}"#);
    let mut notes = Vec::new();
    let mut asked = Vec::new();
    let ended = loop {
        match next_ask(&evolution, &mut notes) {
            Ok(ask) => {
                let verdicts = judge(&ask);
                assert!(evolution.scored(ask.generation, verdicts).unwrap());
                asked.push(ask);
            }
            Err(ended) => break ended,
        }
    };
    let generations_asked: Vec<_> = asked.iter().map(|ask| ask.generation).collect();
    assert_eq!(generations_asked, generations(&notes));
    assert_eq!(generations_asked, [1, 2, 3, 4, 5]);
    for ask in &asked {
        let mut names: Vec<_> = ask.creatures.iter().map(|(uuid, _)| uuid).collect();
        names.sort();
        names.dedup();
        assert_eq!(
            names.len(),
            ask.creatures.len(),
            "a creature is there twice"
        );
    }

    let outcome = ended.result.unwrap();
    let (best, score) = ended.best.unwrap();
    let errors = asked
        .iter()
        .flat_map(|ask| ask.creatures.iter().map(|(_, one)| error_of(one)));
    let least = errors.fold(f64::INFINITY, f64::min);
    assert!(
        (outcome.error - least).abs() < 1e-6,
        "{} is not {least}",
        outcome.error
    );
    assert_eq!(outcome.score, score);
    assert_eq!(
        best.tags().get("error").unwrap(),
        crate::js_text::number(error_of(&best))
    );
    let seen = best.tags().get("seen").unwrap().to_owned();
    let of_event = |note: &Note| match note {
        Note::Event(event) => match &event.what {
            Happening::GenerationComplete(generation) => Some(generation.best_uuid.clone()),
            _ => None,
        },
        _ => None,
    };
    assert_eq!(notes.iter().filter_map(of_event).next_back(), Some(seen));
    assert_eq!(
        outcome.training_outcomes,
        Default::default(),
        "there is nothing to train on"
    );
}

#[test]
fn verdicts_that_nobody_waits_for_change_nothing() {
    let evolution = asking(r#"{"iterations": 2}"#);
    let mut notes = Vec::new();
    let first = next_ask(&evolution, &mut notes).unwrap();
    assert!(!evolution.scored(7, judge(&first)).unwrap());
    let few = evolution.scored(1, Vec::new()).unwrap_err();
    assert!(few.to_string().contains("0 verdicts"), "{few}");
    assert!(evolution.scored(1, judge(&first)).unwrap());
    let second = next_ask(&evolution, &mut notes).unwrap();
    assert_eq!(second.generation, 2);
    assert!(!evolution.scored(1, judge(&first)).unwrap());
    evolution.fail("enough");
    read(&evolution);
}

#[test]
fn a_caller_that_fails_ends_the_run_with_the_best_so_far() {
    let evolution = asking(r#"{"iterations": 100}"#);
    let mut notes = Vec::new();
    let first = next_ask(&evolution, &mut notes).unwrap();
    evolution.scored(1, judge(&first)).unwrap();
    next_ask(&evolution, &mut notes).unwrap();
    evolution.fail("the simulator is gone");
    let ended = next_ask(&evolution, &mut notes).unwrap_err();
    let failure = ended.result.unwrap_err().to_string();
    assert!(failure.contains("the simulator is gone"), "{failure}");
    let (_, score) = ended.best.unwrap();
    let least = judge(&first)
        .iter()
        .map(|one| one.error)
        .fold(f64::INFINITY, f64::min);
    assert!((1.0 - score - least).abs() < 0.1, "{score}");
}

#[test]
fn a_caller_that_never_answers_gets_no_generation() {
    let data = TempDir::new().unwrap();
    let (setup, first) = asked(data.path(), r#"{"iterations": 100, "timeoutMinutes": 1}"#);
    // The time of its first generation is over, and nothing kills it yet.
    let (judge, start) = (Judge::Caller, now() - 8.0 * 60_000.0);
    let run = Evolution::start(
        Setup {
            judge,
            start,
            ..setup
        },
        first,
        Vec::new(),
    )
    .unwrap();
    let mut notes = Vec::new();
    let ended = match next_ask(&run, &mut notes) {
        Ok(_) => next_ask(&run, &mut notes).unwrap_err(),
        Err(ended) => ended,
    };
    let outcome = ended.result.unwrap();
    assert_eq!(outcome.termination_reason, Some(Cut::FirstGenerationWedged));
    assert_eq!((outcome.generation, ended.best.is_none()), (0, true));
}

#[test]
fn a_run_that_the_caller_scores_has_no_outputs_to_weigh() {
    let data = TempDir::new().unwrap();
    let weights = r#"{"outputWeights": [1, 1], "costName": "MSE"}"#;
    let (setup, first) = asked(data.path(), weights);
    let judge = Judge::Caller;
    let refused = Evolution::start(Setup { judge, ..setup }, first, Vec::new());
    let refused = refused.unwrap_err();
    assert!(
        matches!(
            &refused,
            Error::Option {
                why: Refusal::CrossField,
                ..
            }
        ),
        "{refused:?}"
    );
    assert!(
        refused.to_string().contains("Remove outputWeights"),
        "{refused}"
    );
}

/// A run on the options of a Rust program, as [`Setup::new`] reads them.
fn from_options(options: &str) -> Setup {
    Setup::new(options.parse().unwrap(), Judge::Caller)
}

#[test]
fn a_rust_program_gives_operators_dna_and_creatures_with_its_options() {
    let first = Creature::new(2, 1, &mut || 0.25).unwrap();
    let options = format!(
        r#"{{"mutation": ["MOD_BIAS"], "CRISPRs": [{{"id": "gene"}}], "creatures": [{}]}}"#,
        first.to_json().unwrap()
    );
    let first = Creature::from_json(&first.to_json().unwrap()).unwrap();
    let setup = from_options(&options);
    assert_eq!(setup.operators.operators, [MutationOperator::ModifyBias]);
    assert_eq!(setup.dna.len(), 1);
    assert_eq!(setup.dna[0].get("id").as_text(), Some("gene"));
    assert_eq!(setup.creatures.unwrap(), [first]);

    let usual = from_options("{}");
    assert_eq!(usual.operators.operators, Operators::usual().operators);
    assert!(usual.dna.is_empty() && usual.creatures.unwrap().is_empty());
}

#[test]
fn a_run_does_not_start_with_a_list_that_is_not_right() {
    for (options, why) in [
        (r#"{"mutation": "MOD_BIAS"}"#, "mutation must be a list"),
        (r#"{"mutation": ["NOISE"]}"#, "no mutation called 'NOISE'"),
        (r#"{"CRISPRs": {"id": "gene"}}"#, "CRISPRs must be a list"),
        (r#"{"creatures": [{}]}"#, "one of 'creatures'"),
        (
            r#"{"squashBudget": {"squashWeights": {"TANH": 2}}}"#,
            "squashBudget.squashWeights is not supported",
        ),
    ] {
        let first = Creature::new(2, 1, &mut || 0.25).unwrap();
        let refused = Evolution::start(from_options(options), first, Vec::new()).unwrap_err();
        assert!(refused.to_string().contains(why), "{refused}");
    }
}
