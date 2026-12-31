use std::cell::Cell;
use std::fs;

use serde_json::json;
use tempfile::TempDir;

use super::*;
use crate::discovery::log::Level;
use crate::options::Value;

/// The records are 1 in, 0 out, so a creature's MSE is its `weight` squared.
const RECORDS: u64 = 1000;

fn data() -> TempDir {
    let folder = tempfile::tempdir().expect("a folder");
    let record: Vec<u8> = [1.0_f32, 0.0].map(f32::to_le_bytes).concat();
    let half = record.repeat(RECORDS as usize / 2);
    for name in ["0.bin", "1.bin"] {
        fs::write(folder.path().join(name), &half).expect("a file");
    }
    folder
}

/// Gives `weight` times its input.
fn creature(weight: f64) -> Creature {
    let json = json!({
        "input": 1, "output": 1, "forwardOnly": true,
        "neurons": [{"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}],
        "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": weight}],
    });
    Creature::from_json(&json.to_string()).expect("a creature")
}

/// Gives its input and what it gave for the record before, if it remembers that.
fn looping() -> Creature {
    let json = json!({
        "input": 1, "output": 1, "forwardOnly": false,
        "neurons": [{"type": "output", "uuid": "output-0", "bias": 0, "squash": "TANH"}],
        "synapses": [
            {"fromUUID": "input-0", "toUUID": "output-0", "weight": 1},
            {"fromUUID": "output-0", "toUUID": "output-0", "weight": 1},
        ],
    });
    Creature::from_json(&json.to_string()).expect("a creature")
}

struct Setup {
    data: TempDir,
    temporary: TempDir,
    program: RustScorer,
    racing: Racing,
    feedback_loop: bool,
    threads: usize,
}

/// With no program, and no race.
fn setup() -> Setup {
    Setup {
        data: data(),
        temporary: tempfile::tempdir().expect("a folder"),
        program: RustScorer {
            enabled: false,
            binary_path: "rust_scorer".to_string(),
            timeout_ms: 0,
            env: Default::default(),
            batch: true,
        },
        racing: Racing::read(&Value::Undefined).expect("the usual options"),
        feedback_loop: false,
        threads: 2,
    }
}

/// With the program that stands in for the scorer, which `env` tells what to do.
#[cfg(unix)]
fn with_program(env: &[(&str, &str)]) -> Setup {
    let mut setup = setup();
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/scorer");
    setup.program.enabled = true;
    setup.program.binary_path = format!("{folder}/rust_scorer.sh");
    let env = [("FAKE_RECORDS", "1000")].iter().chain(env);
    setup.program.env = env
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect();
    setup
}

impl Setup {
    fn try_to_score(
        &self,
        creatures: &[(&str, &Creature)],
        scored: &[(&str, f64)],
        go_on: &dyn Fn() -> bool,
    ) -> (Result<Option<Scores>, Error>, Vec<String>) {
        let fitness = Fitness {
            data: self.data.path(),
            cost: CostKind::Mse,
            output_weights: None,
            feedback_loop: self.feedback_loop,
            cost_of_growth: 0.0,
            program: &self.program,
            temporary: self.temporary.path(),
            racing: &self.racing,
            fewest: 2,
            threads: self.threads,
        };
        let entrants = creatures.iter();
        let entrants: Vec<_> = entrants
            .map(|&(name, creature)| Entrant { name, creature })
            .collect();
        let mut log = Log::default();
        let scores = fitness.score(&entrants, scored, &mut log, go_on);
        let lines = log.lines.into_iter();
        let lines = lines.map(|line| match line.level {
            Level::Info => line.text,
            level => format!("{}: {}", level.as_str(), line.text),
        });
        (scores, lines.collect())
    }

    fn score(
        &self,
        creatures: &[(&str, &Creature)],
        scored: &[(&str, f64)],
    ) -> (Scores, Vec<String>) {
        let (scores, log) = self.try_to_score(creatures, scored, &|| true);
        (scores.expect("scores").expect("not stopped"), log)
    }
}

fn errors(scores: &Scores) -> Vec<f64> {
    scores.creatures.iter().map(|scored| scored.error).collect()
}

#[test]
fn the_library_scores_when_there_is_no_program() {
    let creatures = [0.5, 0.0, 2.0, 1.0].map(creature);
    let names = ["a", "b", "c", "d"];
    let entrants: Vec<_> = names.into_iter().zip(&creatures).collect();
    let (mut scores, log) = setup().score(&entrants, &[]);
    assert_eq!(errors(&scores), [0.25, 0.0, 4.0, 1.0]);
    assert_eq!(log, Vec::<String>::new());
    assert_eq!((scores.by_library, scores.by_program), (4, 0));
    assert_eq!((scores.calls, scores.records), (0, RECORDS));
    assert_eq!(scores.race, None);
    assert!(scores.creatures.iter().all(|scored| scored.ms > 0.0));

    for (scored, creature) in scores.creatures.iter().zip(&creatures) {
        assert_eq!(scored.given_up_after, None);
        let expected = score_of(creature, scored.error, 0.0).expect("a score");
        assert_eq!(scored.score, expected);
    }
    scores.creatures.sort_by(|a, b| a.error.total_cmp(&b.error));
    assert!(scores.creatures.is_sorted_by(|a, b| a.score > b.score));
}

#[test]
fn nobody_to_score_needs_no_data() {
    let setup = setup();
    fs::remove_dir_all(setup.data.path()).expect("removed");
    let (scores, log) = setup.score(&[], &[("a", 1.0)]);
    assert_eq!((scores, log), (Scores::default(), Vec::new()));

    let creature = creature(1.0);
    let (refused, _) = setup.try_to_score(&[("a", &creature)], &[], &|| true);
    assert!(matches!(refused, Err(Error::Data { .. })), "{refused:?}");
}

#[test]
fn a_creature_that_cannot_be_scored_gets_the_worst_score() {
    // Two inputs, where the data has one.
    let other = json!({
        "input": 2, "output": 1, "forwardOnly": true,
        "neurons": [{"type": "output", "uuid": "output-0", "bias": 0, "squash": "IDENTITY"}],
        "synapses": [{"fromUUID": "input-0", "toUUID": "output-0", "weight": 1}],
    });
    let other = Creature::from_json(&other.to_string()).expect("a creature");
    let (scores, log) = setup().score(&[("b", &creature(1.0)), ("a", &other)], &[]);
    assert_eq!(errors(&scores), [1.0, f64::INFINITY]);
    assert_eq!(scores.creatures[1].score, f64::NEG_INFINITY);
    assert_eq!(scores.by_library, 1);
    let expected = "warn: [NEAT-AI] The creature a gets the worst score: ";
    assert!(log[0].starts_with(expected), "{log:?}");
}

#[test]
fn a_loop_remembers_the_record_before_only_when_asked() {
    let creature = looping();
    let mut setup = setup();
    let forgetful = setup.score(&[("a", &creature)], &[]).0;
    let expected = f64::from(1.0_f32.tanh()).powi(2);
    let error = errors(&forgetful)[0];
    assert!((error - expected).abs() < 1e-6, "{error}");
    setup.feedback_loop = true;
    let remembering = setup.score(&[("a", &creature)], &[]).0;
    assert!(errors(&remembering)[0] > expected + 0.1);
}

#[test]
fn a_scoring_ends_when_nobody_wants_it() {
    let creature = creature(1.0);
    let entrants = [("a", &creature); 40];
    let looks = Cell::new(0);
    let go_on = || {
        looks.set(looks.get() + 1);
        looks.get() < 3
    };
    let (stopped, _) = setup().try_to_score(&entrants, &[], &go_on);
    assert_eq!(stopped, Ok(None));
}

#[cfg(unix)]
mod program {
    use super::*;
    use crate::error::ScorerFault;

    #[test]
    fn it_scores_all_in_one_call() {
        let (straight, looping) = (creature(1.0), looping());
        let setup = with_program(&[("FAKE_ERRORS", "a=0.5 b=0.25 c=0.75")]);
        let entrants = [("a", &straight), ("b", &looping), ("c", &straight)];
        let (scores, log) = setup.score(&entrants, &[]);
        assert_eq!(errors(&scores), [0.5, 0.25, 0.75]);
        let expected = score_of(&straight, 0.5, 0.0).expect("a score");
        assert_eq!(scores.creatures[0].score, expected);
        assert_eq!(
            (scores.calls, scores.by_program, scores.by_library),
            (1, 3, 0)
        );
        assert_eq!(scores.race, None);
        let expected = "[NEAT-AI] Batch scorer partition: 2 forwardOnly batched, 1 recurrent \
                        batched, 0 per-creature";
        assert_eq!(log, [expected]);
    }

    #[test]
    fn it_leaves_loops_that_remember_to_the_library() {
        let (straight, looping) = (creature(1.0), looping());
        let mut setup = with_program(&[("FAKE_ERRORS", "a=0.5 b=0.25")]);
        setup.feedback_loop = true;
        let (scores, log) = setup.score(&[("a", &straight), ("b", &looping)], &[]);
        assert_eq!(errors(&scores)[0], 0.5);
        assert_ne!(errors(&scores)[1], 0.25);
        assert_eq!(
            (scores.calls, scores.by_program, scores.by_library),
            (1, 1, 1)
        );
        let expected = "[NEAT-AI] Batch scorer partition: 1 forwardOnly batched, 0 recurrent \
                        batched, 1 per-creature";
        assert_eq!(log, [expected]);
    }

    #[test]
    fn it_is_not_called_for_nobody_or_when_it_may_not_have_all_at_once() {
        let looping = looping();
        let mut setup = with_program(&[("FAKE_CRASH", "never called")]);
        setup.feedback_loop = true;
        let (scores, log) = setup.score(&[("a", &looping)], &[]);
        assert_eq!((scores.calls, scores.by_library, log.len()), (0, 1, 1));

        setup.feedback_loop = false;
        setup.program.batch = false;
        let (scores, log) = setup.score(&[("a", &looping)], &[]);
        assert_eq!((scores.calls, scores.by_library, log.len()), (0, 1, 0));
    }

    #[test]
    fn the_library_does_what_it_cannot() {
        let creature = creature(1.0);
        let setup = with_program(&[("FAKE_HELP", "--race-stdio of the library's test")]);
        // It knows MSE without being told.
        let (scores, _) = setup.score(&[("a", &creature)], &[]);
        assert_eq!(scores.by_program, 1);

        let mut missing = with_program(&[]);
        missing.program.binary_path = "/nowhere/of/the/library/test".to_string();
        let (scores, log) = missing.score(&[("a", &creature)], &[]);
        assert_eq!((scores.by_library, errors(&scores)), (1, vec![1.0]));
        let expected = "warn: [NEAT-AI] The library scores instead: cannot start the scorer \
                        /nowhere/of/the/library/test: ";
        assert!(log[0].starts_with(expected), "{log:?}");
        let (_, log) = missing.score(&[("a", &creature)], &[]);
        assert_eq!(log, Vec::<String>::new(), "it is said once");
    }

    #[test]
    fn its_failure_is_not_passed_over() {
        let creature = creature(1.0);
        let setup = with_program(&[("FAKE_CRASH", "out of memory")]);
        let (failed, _) = setup.try_to_score(&[("a", &creature)], &[], &|| true);
        let Err(Error::Scorer { why, complaint, .. }) = failed else {
            panic!("{failed:?}");
        };
        assert_eq!((why, &*complaint), (ScorerFault::Failed, "out of memory\n"));
    }

    #[test]
    fn an_error_below_zero_is_the_worst() {
        let creature = creature(1.0);
        let setup = with_program(&[("FAKE_ERRORS", "a=-1")]);
        let (scores, log) = setup.score(&[("a", &creature), ("b", &creature)], &[]);
        assert_eq!(errors(&scores), [f64::INFINITY, 0.5]);
        assert_eq!(scores.creatures[0].score, f64::NEG_INFINITY);
        assert_eq!(scores.by_program, 1);
        let expected = "warn: [NEAT-AI] The creature a gets the worst score: its mean error is -1";
        assert_eq!(log[1], expected);
    }

    #[test]
    fn it_ends_when_nobody_wants_its_answer() {
        let creature = creature(1.0);
        let setup = with_program(&[("FAKE_PAUSE", "60")]);
        let (stopped, _) = setup.try_to_score(&[("a", &creature)], &[], &|| false);
        assert_eq!(stopped, Ok(None));
    }

    #[test]
    fn those_given_up_are_behind_those_scored_on_everything() {
        let creature = creature(1.0);
        let mut setup = with_program(&[("FAKE_ERRORS", "a=0.05 b=0.95 c=0.06 d=0.9 e=0.99")]);
        setup.racing.enabled = true;
        let entrants = ["a", "b", "c", "d", "e"].map(|name| (name, &creature));
        let (scores, log) = setup.score(&entrants, &[("e", -7.0), ("z", f64::NEG_INFINITY)]);
        let seen = scores.creatures.iter().map(|scored| scored.given_up_after);
        let half = Some(RECORDS / 2);
        assert_eq!(seen.collect::<Vec<_>>(), [None, half, None, half, None]);
        // "e" was scored before, so it may not be given up.
        let expected = [-7.0 - 2e-6, -7.0 - 1e-6];
        assert_eq!(
            [scores.creatures[1].score, scores.creatures[3].score],
            expected
        );
        assert_eq!(errors(&scores), [0.05, 0.95, 0.06, 0.9, 0.99]);
        assert_eq!(scores.by_program, 5);
        let race = scores.race.expect("a race");
        assert_eq!((race.abandoned, race.raced), (2, 5));
        let expected = "[NEAT-AI] Racing: 2/5 creatures abandoned at mean corpus fraction \
                        0.500, saving 20.0% of the generation's record scoring";
        assert_eq!(log[1..], [expected]);
    }

    #[test]
    fn everyone_is_scored_on_everything_when_it_cannot_race() {
        let creature = creature(1.0);
        let mut setup = with_program(&[
            ("FAKE_HELP", "--cost, for the library's test"),
            ("FAKE_ERRORS", "a=0.05 b=0.95 c=0.06"),
        ]);
        setup.racing.enabled = true;
        let entrants = ["a", "b", "c"].map(|name| (name, &creature));
        let (scores, log) = setup.score(&entrants, &[]);
        assert!(
            scores
                .creatures
                .iter()
                .all(|scored| scored.given_up_after.is_none())
        );
        assert_eq!(scores.race, None);
        let warning = log.iter().filter(|line| line.starts_with("warn: "));
        let expected = "Every creature is scored on all records: the scorer at ";
        assert!(
            warning.clone().all(|line| line.contains(expected)),
            "{log:?}"
        );
        assert_eq!(warning.count(), 1);
    }
}
