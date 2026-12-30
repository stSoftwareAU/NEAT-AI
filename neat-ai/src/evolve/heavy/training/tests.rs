use std::cell::Cell;

use tempfile::TempDir;

use super::*;
use crate::evolve::member::tests::small;
use crate::evolve::recorded::config;

/// Data in which the output is twice the input, and a trainer with these options.
fn trainer(folder: &TempDir, options: &str, environment: Environment) -> Trainer {
    let records = (0..64).flat_map(|at| {
        let input = f64::from(at) / 32.0 - 1.0;
        [input as f32, 2.0 * input as f32]
    });
    let bytes: Vec<u8> = records.flat_map(f32::to_le_bytes).collect();
    fs::write(folder.path().join("0.bin"), bytes).unwrap();
    Trainer {
        config: Arc::new(config(options)),
        corpus: Arc::new(Corpus::open(folder.path(), 1, 1).unwrap()),
        environment: Arc::new(environment),
        colours: Colours(false),
    }
}

/// An order to train a creature whose output is as many times the input as `weight`
/// says, and whose error was `error`.
fn order(weight: f64, error: f64) -> Order {
    let mut source = Member::new(small(weight));
    source.set_score(error, -error);
    source.set_tag("approach", "fine");
    Order {
        source,
        deadline: None,
        end: None,
        seed: Some(7),
    }
}

fn train(trainer: &Trainer, order: &Order) -> (Result<Lesson, Error>, Vec<String>) {
    let mut log = Log::default();
    let lesson = trainer.train(order, &|| {}, &|| false, &mut log);
    (
        lesson,
        log.lines.into_iter().map(|line| line.text).collect(),
    )
}

const MSE: &str = r#"{"costName":"MSE"}"#;

#[test]
fn a_training_gives_a_better_creature_and_others_on_the_way() {
    let folder = TempDir::new().unwrap();
    let trainer = trainer(&folder, MSE, Environment::default());
    let order = order(1.0, 0.334);
    let is_trained = Cell::new(false);
    let mut log = Log::default();
    let lesson = trainer.train(&order, &|| is_trained.set(true), &|| false, &mut log);
    let Lesson { trained, effect } = lesson.unwrap();

    assert!(is_trained.get());
    assert_eq!(effect, Some(Effect::Improvement));
    assert!(trained.error < 0.334, "{}", trained.error);
    assert_eq!(trained.id, last_eight(order.source.uuid()));
    let tag = |creature: &Creature, name: &str| creature.tags().get(name).map(str::to_owned);
    assert_eq!(
        tag(&trained.creature, "untrained-error").as_deref(),
        Some("0.334")
    );
    assert_eq!(
        tag(&trained.creature, "untrained-score").as_deref(),
        Some("-0.334")
    );
    assert_eq!(tag(&trained.creature, "approach"), None);
    let (backtracked, forward) = (trained.backtracked.unwrap(), trained.forward.unwrap());
    for (creature, variant) in [(backtracked, "overshot"), (forward, "undershot")] {
        assert_eq!(tag(&creature, "trainVariant").as_deref(), Some(variant));
        assert_eq!(tag(&creature, "trainID").as_deref(), Some(&trained.id[..]));
        assert_eq!(tag(&creature, "untrained-error").as_deref(), Some("0.334"));
    }
    assert_eq!(log.lines, vec![]);
}

#[test]
fn the_same_seed_trains_the_same() {
    let folder = TempDir::new().unwrap();
    let trainer = trainer(&folder, MSE, Environment::default());
    let made = |seed| {
        let order = Order {
            seed: Some(seed),
            ..order(1.0, 0.334)
        };
        let trained = train(&trainer, &order).0.unwrap().trained;
        let creatures = [Some(trained.creature), trained.backtracked, trained.forward];
        creatures.map(|creature| identity(&creature.unwrap()))
    };
    assert_eq!(made(3), made(3));
    assert_ne!(made(3), made(4));
}

#[test]
fn a_run_that_is_over_gets_the_training_without_the_rest() {
    let folder = TempDir::new().unwrap();
    let trainer = trainer(&folder, MSE, Environment::default());
    let mut order = order(1.0, 1e-9);
    order.end = Some(1.0);
    let (lesson, log) = train(&trainer, &order);
    let lesson = lesson.unwrap();
    assert!(lesson.trained.backtracked.is_none() && lesson.trained.forward.is_none());
    // Whether the other steps would have helped is not known.
    assert_eq!(lesson.effect, None);
    let id = &lesson.trained.id;
    let higher = format!("Training {id} caused a higher error of ");
    assert_eq!(log.len(), 1);
    assert!(
        log[0].starts_with(&higher) && log[0].ends_with(" from 1e-9"),
        "{}",
        log[0]
    );
}

#[test]
fn a_training_without_time_changes_nothing() {
    let folder = TempDir::new().unwrap();
    let trainer = trainer(&folder, MSE, Environment::default());
    let mut order = order(1.0, 0.334);
    order.deadline = Some(1.0);
    let (lesson, log) = train(&trainer, &order);
    let lesson = lesson.unwrap();
    assert_eq!((lesson.effect, lesson.trained.error), (None, 0.334));
    assert!(lesson.trained.backtracked.is_none());
    assert_eq!(identity(&lesson.trained.creature), order.source.uuid());
    assert!(
        log.iter()
            .any(|line| line.contains("stopped by its deadline")),
        "{log:?}"
    );
}

#[test]
fn what_cannot_be_trained_says_why() {
    let folder = TempDir::new().unwrap();
    for (options, why) in [
        (
            r#"{"costName":"CROSS_ENTROPY"}"#,
            "cost CROSS_ENTROPY is not supported",
        ),
        (
            r#"{"costName":"MSE","feedbackLoop":true}"#,
            "feedbackLoop is not supported",
        ),
        (
            r#"{"costName":"MSE","outputWeights":[1,2]}"#,
            "2 output weights for 1 outputs",
        ),
    ] {
        let trainer = trainer(&folder, options, Environment::default());
        let cause = train(&trainer, &order(1.0, 0.334))
            .0
            .unwrap_err()
            .to_string();
        assert!(cause.contains(why), "{cause}");
    }
}

#[test]
fn a_trace_is_kept_where_the_run_keeps_them() {
    let folder = TempDir::new().unwrap();
    let traces = TempDir::new().unwrap();
    let store = traces.path().join("store");
    let options = format!(
        r#"{{"costName":"MSE","traceStore":{:?}}}"#,
        store.to_str().unwrap()
    );
    let trainer = trainer(&folder, &options, Environment::default());
    let (lesson, log) = train(&trainer, &order(1.0, 0.334));
    let uuid = identity(&lesson.unwrap().trained.creature);
    let trace = fs::read_to_string(store.join(format!("{uuid}.json"))).unwrap();
    assert!(trace.contains("\"trace\""), "{trace}");
    assert_eq!(log, Vec::<String>::new());
}

#[test]
fn a_creature_is_kept_only_while_it_trains() {
    let folder = TempDir::new().unwrap();
    let kept = TempDir::new().unwrap();
    let environment = |path: &Path| {
        let path = path.to_str().unwrap().to_owned();
        [(CAPTURE_FOLDER.to_owned(), path)].into_iter().collect()
    };
    let order = order(1.0, 0.334);
    let trainer_of = |path: &Path| trainer(&folder, MSE, environment(path));
    let (lesson, log) = train(&trainer_of(kept.path()), &order);
    assert!(lesson.is_ok() && log.is_empty(), "{log:?}");
    assert_eq!(fs::read_dir(kept.path()).unwrap().count(), 0);

    let id = last_eight(order.source.uuid());
    let mut log = Log::default();
    let capture = trainer_of(kept.path()).capture(id, order.source.creature(), &mut log);
    let path = kept.path().join(format!("training-task-{id}.json"));
    assert_eq!(capture.unwrap().0, path);
    let same = Creature::from_json(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(identity(&same), order.source.uuid());

    let (lesson, log) = train(&trainer_of(&kept.path().join("gone")), &order);
    assert!(lesson.is_ok());
    assert!(
        log[0].starts_with("[training-capture] cannot write "),
        "{log:?}"
    );
}

#[test]
fn an_error_that_hardly_moved_is_the_same() {
    use Effect::{Improvement, NoChange, Regression};
    let infinite = f64::INFINITY;
    for (after, before, expected) in [
        (0.1, 0.2, Improvement),
        (0.2, 0.1, Regression),
        (0.1, 0.1, NoChange),
        (0.1 + 5e-8, 0.1, NoChange),
        (0.1 - 5e-8, 0.1, NoChange),
        (0.1 + 2e-7, 0.1, Regression),
        (0.1 - 2e-7, 0.1, Improvement),
        (1000.0005, 1000.0, NoChange),
        (1000.002, 1000.0, Regression),
        (999.998, 1000.0, Improvement),
        (5.0, infinite, Improvement),
        (5.0, f64::NAN, Improvement),
    ] {
        assert_eq!(effect(after, before), expected, "{before} to {after}");
    }
}
