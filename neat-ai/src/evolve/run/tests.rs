use neat_core::JsonValue;
use tempfile::TempDir;

use super::*;
use crate::checkpoint;
use crate::colour::Colours;
use crate::evolve::events::Note;
use crate::evolve::judge::Verdict;
use crate::evolve::recorded;
use crate::options::EvolveConfig;

const MINUTE: f64 = 60_000.0;

/// A run of the recorded creature, with some of its settings changed.
struct Started {
    folder: TempDir,
    run: Run,
    stop: Arc<AtomicBool>,
    given: Given,
    first: Creature,
}

fn started(change: impl FnOnce(&mut EvolveConfig)) -> Started {
    let folder = TempDir::new().unwrap();
    let (mut given, first) = recorded::given(folder.path());
    change(Arc::make_mut(&mut given.means.config));
    let notes = Arc::new(Notes::new(false, Colours(false)));
    let stop = Arc::new(AtomicBool::new(false));
    Started {
        folder,
        run: Run::new(notes, now(), None, Arc::clone(&stop)),
        stop,
        given,
        first,
    }
}

/// Deadlines so many milliseconds from now.
fn deadlines(end: f64, hard: f64, first_generation: f64) -> Option<Deadlines> {
    let now = now();
    Some(Deadlines {
        end: now + end,
        overrun: now + end,
        hard: now + hard,
        first_generation: now + first_generation,
    })
}

impl Started {
    fn go(&mut self) -> Result<Outcome, Error> {
        let (given, first) = recorded::given(self.folder.path());
        let given = std::mem::replace(&mut self.given, given);
        let first = std::mem::replace(&mut self.first, first);
        self.run.go(given, first, Vec::new())
    }

    /// What it said, and what happened.
    fn notes(&self) -> (String, Vec<Happening>) {
        let (mut text, mut events) = (String::new(), Vec::new());
        for note in self.run.notes.read(Duration::ZERO) {
            match note {
                Note::Line(line) => text += &format!("{}: {}\n", line.level.as_str(), line.text),
                Note::Event(event) => events.push(event.what),
                Note::Ask(_) => {}
            }
        }
        (text, events)
    }
}

fn generations(events: &[Happening]) -> Vec<&Generation> {
    let mut all = Vec::new();
    for event in events {
        if let Happening::GenerationComplete(generation) = event {
            all.push(&**generation);
        }
    }
    all
}

#[test]
fn a_run_ends_after_its_generations() {
    let mut started = started(|config| {
        config.iterations = 5.0;
        config.log = 2;
    });
    let outcome = started.go().unwrap();
    let (said, events) = started.notes();
    let best = started.run.best().unwrap();

    assert_eq!((outcome.generation, outcome.termination_reason), (5, None));
    assert_eq!(best.score(), Some(outcome.score));
    assert_eq!(best.tagged_number("error"), Some(outcome.error));
    let told = generations(&events);
    let numbers: Vec<_> = told.iter().map(|one| one.generation).collect();
    assert_eq!(numbers, [1, 2, 3, 4, 5]);
    assert_eq!(told[4].best_fitness, outcome.score);
    let time: f64 = told.iter().map(|one| one.elapsed_ms).sum();
    assert!(time <= outcome.time, "{time} of {}", outcome.time);

    let totals = &outcome.phase_timing_totals;
    assert_eq!(totals.generations, 5);
    assert_eq!(totals.total_ms, outcome.time);
    let fitness: f64 = told.iter().map(|one| one.phase_timing.fitness_ms).sum();
    assert!((totals.fitness_ms - fitness).abs() < 1e-6);
    assert_eq!(outcome.scorer_utilisation.generations, 5);
    let improvement = &outcome.score_improvement;
    assert_eq!(improvement.initial_score, told[0].best_fitness);
    assert_eq!(improvement.final_score, outcome.score);

    // Every second generation, and the last one.
    let lines: Vec<_> = said
        .lines()
        .filter(|line| line.starts_with("info: Generation "))
        .collect();
    assert_eq!(lines.len(), 3, "{said}");
    let start = format!("info: Generation 5 score {} (avg: ", number(outcome.score));
    assert!(lines[2].starts_with(&start), "{}", lines[2]);
    let end = format!(" error {} avg time ", number(outcome.error));
    assert!(lines[2].contains(&end), "{}", lines[2]);
}

#[test]
fn a_run_ends_once_it_is_good_enough() {
    let mut started = started(|config| {
        config.iterations = 30.0;
        config.target_error = 1e6;
        config.cost_name = "MSE".to_owned();
    });
    let outcome = started.go().unwrap();
    assert_eq!((outcome.generation, outcome.termination_reason), (1, None));
}

#[test]
fn a_run_ends_when_its_time_is_over() {
    let mut started = started(|config| config.iterations = 1e6);
    started.run.deadlines = deadlines(300.0, MINUTE, MINUTE);
    let outcome = started.go().unwrap();
    assert!(outcome.generation > 1);
    assert!(outcome.time >= 300.0, "{}", outcome.time);
    assert_eq!(outcome.termination_reason, None);
}

#[test]
fn a_run_past_its_last_deadline_keeps_what_was_complete() {
    let mut started = started(|config| config.iterations = 1e6);
    // The end is later, as if the generation had hung.
    started.run.deadlines = deadlines(MINUTE, 300.0, MINUTE);
    let outcome = started.go().unwrap();
    let (said, events) = started.notes();
    assert_eq!(outcome.termination_reason, Some(Cut::HardDeadline));
    let complete = generations(&events);
    assert_eq!(outcome.generation as usize, complete.len());
    assert!(outcome.generation > 0);
    assert_eq!(outcome.score, complete.last().unwrap().best_fitness);
    let line = format!(
        "exceeded during generation {} — abandoning the in-flight generation and keeping the {} \
         generation(s) already evolved",
        outcome.generation + 1,
        outcome.generation
    );
    assert!(said.contains(&line), "{said}");
    assert!(said.contains("— abandoning 0 in-flight task(s)"), "{said}");
}

#[test]
fn a_run_whose_caller_stops_answering_keeps_what_was_complete() {
    let mut started = started(|config| config.iterations = 1e6);
    started.given.means.corpus = None;
    started.run.deadlines = deadlines(MINUTE, 1_000.0, MINUTE);
    let (hearing, notes) = (
        Arc::clone(&started.given.hearing),
        Arc::clone(&started.run.notes),
    );
    // It answers twice, and never again.
    let caller = std::thread::spawn(move || {
        let mut generations = Vec::new();
        while generations.len() < 3 {
            for note in notes.read(Duration::from_secs(60)) {
                let Note::Ask(ask) = note else { continue };
                if generations.len() < 2 {
                    let verdict = Verdict {
                        error: 0.5,
                        ..Verdict::default()
                    };
                    let verdicts = vec![verdict; ask.creatures.len()];
                    assert!(hearing.answer(ask.generation, verdicts).unwrap());
                }
                generations.push(ask.generation);
            }
        }
        generations
    });
    let outcome = started.go().unwrap();
    assert_eq!(caller.join().unwrap(), [1, 2, 3]);
    assert_eq!(outcome.generation, 2);
    assert_eq!(outcome.termination_reason, Some(Cut::HardDeadline));
    assert!(outcome.time >= 1_000.0, "{}", outcome.time);
    assert_eq!(outcome.error, 0.5);
    assert!(started.run.best().is_some());

    // The caller may be stuck as well, so somebody watches until it has heard of it.
    assert!(started.run.take_watchdog().is_some());
}

#[test]
fn a_run_with_data_is_watched_until_its_end() {
    let mut started = started(|config| config.iterations = 1.0);
    started.run.deadlines = deadlines(MINUTE, MINUTE, MINUTE);
    started.go().unwrap();
    assert!(started.run.take_watchdog().is_none());
}

#[test]
fn a_first_generation_that_takes_too_long_leaves_nothing() {
    let mut started = started(|config| config.iterations = 1e6);
    started.run.deadlines = deadlines(MINUTE, MINUTE, -1.0);
    let outcome = started.go().unwrap();
    let (said, _) = started.notes();
    assert!(started.run.best().is_none());
    assert_eq!(outcome.generation, 0);
    assert_eq!(outcome.termination_reason, Some(Cut::FirstGenerationWedged));
    assert_eq!(outcome.score, f64::NEG_INFINITY);
    assert!(
        said.contains(
            "error: [Neat] First generation wedged after 0s (first-generation bound passed) — \
             stalled in population; in-flight: none (0 discovery, 0 training) — abandoning \
             generation 1; no generation was evolved"
        ),
        "{said}"
    );
}

#[test]
fn a_first_generation_may_take_longer_than_the_run() {
    let mut started = started(|config| config.iterations = 1e6);
    started.run.deadlines = deadlines(-2.0, -1.0, MINUTE);
    let outcome = started.go().unwrap();
    assert!(started.run.best().is_some());
    assert_eq!(outcome.generation, 1);
    assert_eq!(outcome.termination_reason, Some(Cut::HardDeadline));
}

#[test]
fn a_run_that_is_told_to_stop_completes_the_generation() {
    let store = TempDir::new().unwrap();
    let folder = store.path().join("creatures");
    let mut started = started(|config| {
        config.iterations = 1e6;
        config.creature_store = Some(folder.display().to_string());
    });
    started.stop.store(true, Ordering::Relaxed);
    let outcome = started.go().unwrap();
    assert_eq!((outcome.generation, outcome.termination_reason), (1, None));
    let saved = checkpoint::load(&folder).unwrap();
    assert!(saved.creatures.len() > 10);
}

#[test]
fn the_population_is_saved_after_each_generation_and_at_the_end() {
    let store = TempDir::new().unwrap();
    let folder = store.path().join("creatures");
    let mut started = started(|config| {
        config.iterations = 3.0;
        config.creature_store = Some(folder.display().to_string());
        config.checkpoint_every_generation = true;
    });
    let outcome = started.go().unwrap();
    assert!(outcome.phase_timing_totals.checkpoint_write_ms > 0.0);
    let (_, events) = started.notes();
    let told = generations(&events);
    assert!(
        told.iter()
            .all(|one| one.phase_timing.checkpoint_write_ms > Some(0.0))
    );
    let saved = checkpoint::load(&folder).unwrap();
    assert_eq!(saved.creatures.len(), told[2].population_size);
}

#[test]
fn a_run_that_cannot_save_fails_and_still_has_its_best_creature() {
    let store = TempDir::new().unwrap();
    let file = store.path().join("file");
    std::fs::write(&file, "in the way").unwrap();
    let mut started = started(|config| {
        config.iterations = 2.0;
        config.creature_store = Some(file.join("creatures").display().to_string());
    });
    let failed = started.go().unwrap_err();
    assert!(matches!(failed, Error::File { .. }), "{failed}");
    assert!(started.run.best().is_some());
}

#[test]
fn a_training_that_ends_late_joins_in_one_more_generation() {
    let mut started = started(|config| {
        config.iterations = 1.0;
        config.train_per_gen = 1;
        config.cost_name = "MSE".to_owned();
    });
    started.given.means.cost = rust_scorer::cost::CostKind::from_name("MSE").unwrap();
    let outcome = started.go().unwrap();
    let (said, _) = started.notes();
    assert_eq!(outcome.generation, 2, "{said}");
    assert_eq!(outcome.termination_reason, None);
    let trainings = outcome.training_outcomes;
    let count = trainings.improvements + trainings.regressions + trainings.no_change;
    assert!(count > 0, "{trainings:?}");
    assert!(
        said.contains("Running one more generation to merge 1 settled result(s) (training: 1, "),
        "{said}"
    );
}

#[test]
fn a_run_waits_for_a_training_even_when_its_time_is_over() {
    let mut started = started(|config| {
        config.iterations = 1e6;
        config.train_per_gen = 1;
        config.cost_name = "MSE".to_owned();
    });
    started.given.means.cost = rust_scorer::cost::CostKind::from_name("MSE").unwrap();
    started.run.deadlines = deadlines(300.0, MINUTE, MINUTE);
    let outcome = started.go().unwrap();
    let (said, _) = started.notes();
    assert!(outcome.generation > 1);
    if outcome.termination_reason == Some(Cut::Overrun) {
        assert!(said.contains("[Neat] Training over-run: "), "{said}");
    }
}

#[test]
fn an_outcome_reads_as_the_package_has_it() {
    let mut started = started(|config| config.iterations = 1.0);
    let mut outcome = started.go().unwrap();
    outcome.termination_reason = Some(Cut::FirstGenerationWedged);
    let json = JsonValue::parse(&serde_json::to_string(&outcome).unwrap()).unwrap();
    let names: Vec<_> = json
        .as_object()
        .unwrap()
        .iter()
        .map(|(name, _)| name)
        .collect();
    assert_eq!(
        names,
        [
            "error",
            "score",
            "generation",
            "time",
            "phaseTimingTotals",
            "scorerUtilisation",
            "trainingOutcomes",
            "scoreImprovement",
            "terminationReason",
        ]
    );
    let reason = json.as_object().unwrap().get("terminationReason").unwrap();
    assert_eq!(reason.as_str(), Some("first-generation-wedged"));
}
