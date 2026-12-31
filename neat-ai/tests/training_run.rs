//! Real training runs, held to what `trainDir` gave when NEAT-AI-Backpropagation
//! was a library of its own (NEAT-AI#4620).

mod common;

use std::fs;
use std::path::Path;

use neat_ai::Error;
use neat_ai::training::finish::Finish;
use neat_ai::training::outcome::{self, BestMeasure, Finalisation};
use neat_ai::training::request::{Config, Plan};
use neat_ai::training::run::{Trained, train, train_and_finish};
use neat_ai::training::settings::{self, SettingsOptions};
use neat_core::creature_validate::ValidateOptions;
use neat_core::{Creature, JsonObject, JsonValue};
use tempfile::TempDir;

use common::{fields, fixture, given, list, number, text};

/// A time after the recorded hard deadline.
const NOW: f64 = 1_800_000_000_000.0;

fn items<'a>(of: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    of.get(name).and_then(JsonValue::as_array).expect("a list")
}

fn part<'a>(of: &'a JsonObject, name: &str) -> &'a JsonObject {
    fields(of.get(name).expect("a part"))
}

fn optional(of: &JsonObject, name: &str) -> Option<f64> {
    given(of, name).map(|value| number(Some(value)))
}

fn flag(of: &JsonObject, name: &str) -> bool {
    given(of, name) == Some(&JsonValue::Bool(true))
}

/// Writes the records of a case, `partition` to a file.
fn write_data(folder: &Path, case: &JsonObject) {
    let records = items(case, "dataset");
    let size = optional(case, "partition").map_or(records.len(), |size| size as usize);
    for (file, records) in records.chunks(size).enumerate() {
        let values = records.iter().map(fields).flat_map(|record| {
            let values = items(record, "input").iter().chain(items(record, "output"));
            values.map(|value| number(Some(value)) as f32)
        });
        let bytes: Vec<u8> = values.flat_map(f32::to_le_bytes).collect();
        fs::write(folder.join(format!("{file}.bin")), bytes).expect("a file");
    }
}

fn tag<'a>(creature: &'a JsonObject, name: &str) -> Option<&'a str> {
    let tags = given(creature, "tags")?.as_array()?;
    let tag = tags
        .iter()
        .map(fields)
        .find(|tag| text(tag, "name") == name)?;
    Some(text(tag, "value"))
}

/// Trains the creature of a case on its own data, after `change` to the plan.
fn run(case: &JsonObject, change: impl FnOnce(&mut Plan)) -> Result<Trained, Error> {
    with_plan(case, |creature, mut plan, carried| {
        change(&mut plan);
        train(creature, plan, carried, || NOW)
    })
}

/// Shows `see` the creature of a case, the plan to train it and its own error.
fn with_plan<T>(case: &JsonObject, see: impl FnOnce(&JsonObject, Plan, Option<f64>) -> T) -> T {
    let folder = TempDir::new().expect("a folder");
    write_data(folder.path(), case);
    let traces = folder.path().join("traces");
    let traces = traces.to_str().expect("a path");
    let (options, sent) = (part(case, "options"), part(case, "request"));
    // What the TypeScript sent, with its synapses in order.
    let creature = part(sent, "creature");
    let settings = SettingsOptions {
        iterations: optional(options, "iterations"),
        target_error: optional(options, "targetError"),
        training_sample_rate: optional(options, "trainingSampleRate"),
        training_time_out_minutes: optional(options, "trainingTimeOutMinutes"),
        hard_deadline_ts: optional(options, "hardDeadlineTS"),
    };
    let plan = Plan {
        records: items(case, "dataset").len() as f64,
        settings: settings::resolve(NOW, &settings),
        config: Config {
            disable_random_samples: flag(options, "disableRandomSamples"),
            learning_rate: number(sent.get("learningRate")),
            learning_rate_strategy: text(sent, "learningRateStrategy"),
            learning_rate_decay: number(sent.get("learningRateDecay")),
            normalise_gradients: flag(sent, "normaliseGradients"),
            maximum_bias_adjustment_scale: number(sent.get("maximumBiasAdjustmentScale")),
            maximum_weight_adjustment_scale: number(sent.get("maximumWeightAdjustmentScale")),
        },
        training_data: folder.path().to_str().expect("a path"),
        trace_store: flag(case, "traceStore").then_some(traces),
        cost: text(case, "cost"),
        trainer: given(options, "trainer").map(|_| text(options, "trainer")),
        output_weights: given(options, "outputWeights").map(|_| {
            let weights = items(options, "outputWeights").iter();
            weights.map(|weight| number(Some(weight))).collect()
        }),
        drawn_seed: given(sent, "seed")
            .and_then(JsonValue::as_number)
            .unwrap_or(4242.0),
        seed_override: None,
        step_scale_override: None,
    };
    let carried = outcome::carried_error(tag(creature, "error"), tag(creature, "untrained-error"));
    see(creature, plan, carried)
}

fn close(found: f64, expected: f64, within: f64, what: &str) {
    let off = (found - expected).abs();
    assert!(off <= within, "{what}: {found} is not {expected}");
}

/// Checks the named numbers of each row, in whatever order the rows are.
fn same_rows(found: &JsonObject, expected: &JsonObject, name: &str) {
    let rows = ["neurons", "synapses"];
    for (list, ids, value) in [
        (rows[0], ["uuid", "uuid"], "bias"),
        (rows[1], ["fromUUID", "toUUID"], "weight"),
    ] {
        let (found, expected) = (items(found, list), items(expected, list));
        assert_eq!(found.len(), expected.len(), "{name} {list}");
        let id = |row: &JsonObject| {
            let role = row.get("type").cloned();
            (ids.map(|id| row.get(id).cloned()), role)
        };
        for row in expected.iter().map(fields) {
            let mut found = found.iter().map(fields);
            let same = found.find(|found| id(found) == id(row));
            let same = same.unwrap_or_else(|| panic!("{name}: no {:?}", id(row)));
            if let Some(expected) = optional(row, value) {
                let what = format!("{name} {:?}", id(row));
                let found = optional(same, value)
                    .unwrap_or_else(|| panic!("{what}: {same:?}, not {row:?}"));
                close(found, expected, 1e-5, &what);
            }
        }
    }
}

#[test]
fn the_recorded_runs_come_out_as_they_did() {
    let recorded = fixture("training/cases.json");
    for case in list(&recorded, "cases").iter().map(fields) {
        let name = text(case, "name");
        if name == "seeded_random_draws" {
            // Its seed was drawn, and was not kept.
            continue;
        }
        let expected = part(case, "outcome");
        let trained = run(case, |_| {}).unwrap_or_else(|error| panic!("{name}: {error}"));

        let outcome = &trained.outcome;
        close(
            outcome.error.expect("an error"),
            number(expected.get("error")),
            1e-6,
            name,
        );
        assert_eq!(
            Some(outcome.iteration),
            optional(expected, "iteration"),
            "{name}"
        );
        assert_eq!(outcome.timed_out, flag(expected, "timedOut"), "{name}");
        let measure = outcome.best_measure.map(BestMeasure::kind);
        assert_eq!(measure, Some(text(expected, "bestMeasure")), "{name}");

        let response = part(case, "response");
        let best = JsonValue::parse(text(response, "bestCreatureJson")).expect("JSON");
        match trained.creature {
            Some(creature) => same_rows(fields(&creature), fields(&best), name),
            None => assert_eq!(name, "expired_deadline"),
        }
        let traced = given(case, "bestTrace").map(fields);
        assert_eq!(trained.trace.is_some(), traced.is_some(), "{name}");
        if let (Some(trace), Some(traced)) = (&trained.trace, traced) {
            same_rows(fields(trace), traced, name);
        }
    }
}

#[test]
fn the_same_seed_draws_the_same_records() {
    let recorded = fixture("training/cases.json");
    let case = named(&recorded, "seeded_random_draws");
    let [once, again, other] = [1.0, 1.0, 2.0].map(|seed| {
        let half = |plan: &mut Plan| {
            plan.settings.training_sample_rate = 0.5;
            plan.drawn_seed = seed;
        };
        let trained = run(case, half).expect("trained");
        trained.creature.expect("a creature")
    });
    assert_eq!(once, again);
    assert_ne!(once, other);
}

fn named<'a>(recorded: &'a JsonValue, name: &str) -> &'a JsonObject {
    let mut cases = list(recorded, "cases").iter().map(fields);
    cases
        .find(|case| text(case, "name") == name)
        .expect("a case")
}

#[test]
fn the_tags_of_a_synapse_stay_on_it() {
    let recorded = fixture("training/cases.json");
    let case = named(&recorded, "frozen_parts_and_metadata");
    let trained = run(case, |_| {}).expect("trained");
    let tags = |creature: &JsonObject| -> Vec<_> {
        let rows = items(creature, "synapses").iter().map(fields);
        let mut tags: Vec<_> = rows
            .map(|row| {
                let ends = ["fromUUID", "toUUID"].map(|end| text(row, end).to_string());
                (ends, given(row, "tags").map(ToString::to_string))
            })
            .collect();
        tags.sort();
        tags
    };
    let given = tags(part(case, "creature"));
    assert!(given.iter().any(|(_, tags)| tags.is_some()));
    assert_eq!(tags(fields(&trained.creature.expect("a creature"))), given);
}

#[test]
fn a_run_that_is_late_keeps_what_it_learnt_and_skips_the_rest() {
    let recorded = fixture("training/cases.json");
    let case = named(&recorded, "best_epoch_is_not_last");
    // The trainer has all the time it needs, and the clock then says otherwise.
    let trained = run(case, |plan| plan.settings.timeout_ts = NOW).expect("trained");
    assert_eq!(trained.outcome.finalisation, Finalisation::Full);
    let late = run(case, |plan| plan.settings.timeout_ts = NOW - 1.0).expect("trained");
    assert_eq!(late.outcome.finalisation, Finalisation::Stopped);
    assert!(!late.outcome.timed_out);
    assert_eq!(late.creature, trained.creature);
}

#[test]
fn what_the_trainer_cannot_do_is_an_error_that_says_why() {
    let recorded = fixture("training/cases.json");
    let case = named(&recorded, "best_epoch_is_not_last");
    let missing = run(case, |plan| plan.training_data = "/no/such/folder");
    match missing {
        Err(Error::Training(why)) => assert!(why.contains("/no/such/folder"), "{why}"),
        other => panic!("expected an error, got {other:?}"),
    }
    let half = run(case, |plan| plan.settings.iterations = 1.5);
    let whole = "training needs a whole number of 0 or more as its iterations, not 1.5";
    assert_eq!(half, Err(Error::invalid(whole)));
    let cost = run(case, |plan| plan.cost = "MAPE");
    assert_eq!(cost, Err(Error::invalid("the trainer has no cost MAPE")));
}

/// The ends and the weight of each connection.
fn connections(creature: &Creature) -> Vec<(String, String, f64)> {
    let synapses = creature.structure().synapses.iter();
    let ends = synapses.map(|one| (one.from_uuid.clone(), one.to_uuid.clone(), one.weight));
    ends.collect()
}

#[test]
fn a_finished_training_keeps_the_new_connections_that_it_found_useful() {
    let recorded = fixture("training/cases.json");
    let case = named(&recorded, "synthetic_synapses");
    let creature = &part(case, "creature").clone();
    let given = Creature::from_json(&JsonValue::Object(creature.clone()).to_string());
    let given = connections(&given.expect("a creature"));
    for try_connections in [false, true] {
        let how = Finish {
            try_connections,
            plank_constant: 1e-7,
            feedback_loop: false,
        };
        let complete = with_plan(case, |_, plan, carried| {
            train_and_finish(creature, plan, carried, &how, &mut || 0.0, &|| NOW)
        });
        let complete = complete.expect("trained");
        assert_eq!(complete.trained_at, NOW);
        let finished = complete.finished.expect("a creature");
        let found = connections(&finished.creature);
        let rules = ValidateOptions::default();
        finished
            .creature
            .validate(&rules)
            .expect("a sound creature");
        let new = found
            .iter()
            .filter(|(from, to, _)| !given.iter().any(|given| (&given.0, &given.1) == (from, to)));
        assert_eq!(new.count() > 0, try_connections);
        assert!(found.iter().all(|(_, _, weight)| *weight != 0.0));
    }
}
