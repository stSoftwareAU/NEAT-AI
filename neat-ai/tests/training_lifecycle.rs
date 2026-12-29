//! The training lifecycle on the Rust alone. The recorded cases are what
//! `trainDir` did before its lifecycle moved (NEAT-AI#4489).

mod common;

use std::fs;

use neat_ai::training::outcome::{self, BestMeasure, Finalisation, Outcome, Response, Run};
use neat_ai::training::request::{self, Config, Library, Plan, TrainRequest};
use neat_ai::training::settings::{self, SettingsOptions};
use neat_ai::training::trace::{self, Rows, Synapse};
use neat_ai::training::{dataset, finalisation, refusal};
use neat_core::{JsonObject, JsonValue};

use common::{fields, given, list, number, text};

/// A time after the recorded hard deadline.
const NOW: f64 = 1_800_000_000_000.0;
const DRAWN_SEED: f64 = 4242.0;
const CAPABLE: Library = Library {
    deadline: true,
    target_error: true,
};

fn recorded() -> JsonValue {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../test/fixtures/training/cases.json"
    );
    let text = fs::read_to_string(path).expect("the recorded cases are in the repository");
    JsonValue::parse(&text).expect("the recorded cases are JSON")
}

fn cases(recorded: &JsonValue) -> Vec<&JsonObject> {
    let cases = list(recorded, "cases");
    assert_eq!(cases.len(), 12);
    cases.iter().map(fields).collect()
}

fn named<'a>(recorded: &'a JsonValue, name: &str) -> &'a JsonObject {
    let mut cases = cases(recorded).into_iter();
    cases
        .find(|case| text(case, "name") == name)
        .unwrap_or_else(|| panic!("no case named {name}"))
}

fn part<'a>(case: &'a JsonObject, name: &str) -> &'a JsonObject {
    fields(
        case.get(name)
            .unwrap_or_else(|| panic!("nothing named {name}")),
    )
}

fn items<'a>(case: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    let items = case.get(name).and_then(JsonValue::as_array);
    items.unwrap_or_else(|| panic!("no list named {name}"))
}

fn optional_number(case: &JsonObject, name: &str) -> Option<f64> {
    given(case, name).map(|value| number(Some(value)))
}

fn optional_text<'a>(case: &'a JsonObject, name: &str) -> Option<&'a str> {
    given(case, name).map(|_| text(case, name))
}

fn flag(case: &JsonObject, name: &str) -> bool {
    given(case, name) == Some(&JsonValue::Bool(true))
}

fn weights(case: &JsonObject) -> Option<Vec<f64>> {
    given(case, "outputWeights").map(|_| {
        let weights = items(case, "outputWeights").iter();
        weights.map(|weight| number(Some(weight))).collect()
    })
}

fn settings_options(options: &JsonObject) -> SettingsOptions {
    SettingsOptions {
        iterations: optional_number(options, "iterations"),
        target_error: optional_number(options, "targetError"),
        training_sample_rate: optional_number(options, "trainingSampleRate"),
        training_time_out_minutes: optional_number(options, "trainingTimeOutMinutes"),
        hard_deadline_ts: optional_number(options, "hardDeadlineTS"),
    }
}

#[test]
fn the_recorded_runs_are_asked_for_as_typescript_asked() {
    let recorded = recorded();
    for case in cases(&recorded) {
        let name = text(case, "name");
        let creature = part(case, "creature");
        let options = part(case, "options");
        let sent = part(case, "request");

        let records = items(case, "dataset").len();
        let per_file = optional_number(case, "partition").map_or(records, |size| size as usize);
        let record_bytes = (number(creature.get("input")) + number(creature.get("output"))) * 4.0;
        let folder = tempfile::tempdir().expect("a temporary folder");
        for (file, start) in (0..records).step_by(per_file).enumerate() {
            let bytes = per_file.min(records - start) * record_bytes as usize;
            let path = folder.path().join(format!("{file}.bin"));
            fs::write(path, vec![0; bytes]).expect("a file");
        }
        fs::write(folder.path().join("notes.txt"), [0; 64]).expect("a file");

        let files = records.div_ceil(per_file) as u64;
        let size = dataset::DatasetSize {
            files,
            records: records as u64,
        };
        let found = dataset::survey(folder.path(), record_bytes as u64);
        assert_eq!(found, Ok(dataset::Survey::Found(size)), "{name}");
        let in_order = flag(options, "disableRandomSamples");
        let draws = if in_order { 0 } else { files };
        assert_eq!(size.order_draws(in_order), draws, "{name}");

        let candidacy = refusal::Candidacy {
            forward_only: flag(creature, "forwardOnly"),
            dropout_rate: optional_number(options, "dropoutRate"),
            gradient_orthogonalisation: optional_text(options, "gradientOrthogonalisation"),
            feedback_loop: flag(options, "feedbackLoop"),
            sparse_ratio: optional_number(options, "sparseRatio"),
        };
        assert_eq!(refusal::refusal(&candidacy), None, "{name}");

        let trace_store = flag(case, "traceStore").then_some("/traces");
        let built = request::build(Plan {
            records: size.records as f64,
            settings: settings::resolve(NOW, &settings_options(options)),
            // Core resolves the learning rates and scales, so take what it sent.
            config: Config {
                disable_random_samples: flag(sent, "disableRandomSamples"),
                learning_rate: number(sent.get("learningRate")),
                learning_rate_strategy: text(sent, "learningRateStrategy"),
                learning_rate_decay: number(sent.get("learningRateDecay")),
                normalise_gradients: flag(sent, "normaliseGradients"),
                maximum_bias_adjustment_scale: number(sent.get("maximumBiasAdjustmentScale")),
                maximum_weight_adjustment_scale: number(sent.get("maximumWeightAdjustmentScale")),
            },
            training_data: "/data",
            output_dir: "/out",
            trace_store,
            cost: text(case, "cost"),
            trainer: optional_text(options, "trainer"),
            output_weights: weights(options),
            drawn_seed: DRAWN_SEED,
            seed_override: None,
            step_scale_override: None,
            library: CAPABLE,
        });

        let expected = TrainRequest {
            training_data: "/data",
            output_dir: "/out",
            epochs: number(sent.get("epochs")),
            max_records: optional_number(sent, "maxRecords"),
            seed: if name == "seeded_random_draws" {
                DRAWN_SEED
            } else {
                number(sent.get("seed"))
            },
            disable_random_samples: flag(sent, "disableRandomSamples"),
            learning_rate: number(sent.get("learningRate")),
            learning_rate_strategy: text(sent, "learningRateStrategy"),
            learning_rate_decay: number(sent.get("learningRateDecay")),
            normalise_gradients: flag(sent, "normaliseGradients"),
            maximum_bias_adjustment_scale: number(sent.get("maximumBiasAdjustmentScale")),
            maximum_weight_adjustment_scale: number(sent.get("maximumWeightAdjustmentScale")),
            step_scale: number(sent.get("stepScale")),
            trace_store,
            deadline_epoch_ms: optional_number(sent, "deadlineEpochMs"),
            cost: optional_text(sent, "cost"),
            ordinary: given(sent, "variational")
                .is_some_and(|mode| text(fields(mode), "mode") == "ordinary"),
            output_weights: weights(sent),
            target_error: optional_number(sent, "targetError"),
        };
        assert_eq!(built, expected, "{name}");
    }
}

fn tag<'a>(creature: &'a JsonObject, name: &str) -> Option<&'a str> {
    given(creature, "tags")?;
    let mut tags = items(creature, "tags").iter().map(fields);
    let tag = tags.find(|tag| text(tag, "name") == name)?;
    Some(text(tag, "value"))
}

/// Judges a case's recorded answer, one millisecond after its hard deadline
/// when it has one.
fn judged(case: &JsonObject) -> Outcome {
    let creature = part(case, "creature");
    let response = part(case, "response");
    let measure = part(response, "bestMeasure");
    let best_measure = match text(measure, "kind") {
        "full" => BestMeasure::Full(number(measure.get("mse"))),
        "partial" => BestMeasure::Partial,
        "unmeasured" => BestMeasure::Unmeasured,
        other => panic!("no measure called {other}"),
    };
    let stopped = given(response, "timeout").map(fields);
    let deadline = optional_number(part(case, "options"), "hardDeadlineTS");
    outcome::judge(&Run {
        carried_error: outcome::carried_error(
            tag(creature, "error"),
            tag(creature, "untrained-error"),
        ),
        now: deadline.map_or(NOW, |deadline| deadline + 1.0),
        timeout_ts: deadline.unwrap_or(0.0),
        response: Response::Deadline {
            best_measure,
            completed_epochs: number(response.get("completedEpochs")),
            timed_out: flag(response, "timedOut"),
            weights_changed: stopped.is_some_and(|stopped| flag(stopped, "weightsChanged")),
            phase: stopped.map(|stopped| text(stopped, "phase").to_string()),
        },
    })
}

#[test]
fn the_recorded_answers_are_read_as_typescript_read_them() {
    let recorded = recorded();
    for case in cases(&recorded) {
        let name = text(case, "name");
        let expected = part(case, "outcome");
        let outcome = judged(case);
        assert_eq!(outcome.error, Some(number(expected.get("error"))), "{name}");
        assert_eq!(
            outcome.iteration,
            number(expected.get("iteration")),
            "{name}"
        );
        assert_eq!(outcome.timed_out, flag(expected, "timedOut"), "{name}");
        assert_eq!(
            outcome.best_measure.map(BestMeasure::kind),
            Some(text(expected, "bestMeasure")),
            "{name}"
        );
        if name == "expired_deadline" {
            assert_eq!(outcome.finalisation, Finalisation::Input);
            assert_eq!(outcome.error, Some(0.4321));
        } else {
            assert_eq!(outcome.finalisation, Finalisation::Full, "{name}");
        }
    }
}

#[test]
fn the_best_epoch_is_kept_when_later_ones_are_worse() {
    let recorded = recorded();
    for name in [
        "best_epoch_is_not_last",
        "worst_epoch_last_keeps_everything",
    ] {
        let case = named(&recorded, name);
        let journal: Vec<_> = items(case, "journal").iter().map(fields).collect();
        let accepted = journal.iter().filter(|epoch| flag(epoch, "accepted"));
        let best = accepted
            .map(|epoch| number(epoch.get("afterMse")))
            .fold(f64::INFINITY, f64::min);
        let last = journal.last().expect("an epoch");
        assert!(!flag(last, "accepted"), "{name}");
        assert!(number(last.get("afterMse")) > best, "{name}");
        assert_eq!(judged(case).error, Some(best), "{name}");
    }
}

#[test]
fn an_older_trainers_journal_gives_the_same_best_error() {
    let recorded = recorded();
    let mut replayed = 0;
    for case in cases(&recorded) {
        let name = text(case, "name");
        let journal = items(case, "journal");
        if journal.is_empty() {
            continue;
        }
        let lines: String = journal
            .iter()
            .map(|epoch| {
                let epoch = epoch.to_string();
                let rest = epoch.strip_prefix('{').expect("an object");
                format!("{{\"kind\":\"epoch\",{rest}\n")
            })
            .collect();
        let folder = tempfile::tempdir().expect("a temporary folder");
        let path = folder.path().join("journal.jsonl");
        fs::write(&path, lines).expect("a journal");

        let outcome = outcome::judge(&Run {
            carried_error: None,
            now: NOW,
            timeout_ts: 0.0,
            response: Response::Legacy {
                best_mse: Some(9.0),
                epochs: 99.0,
                journal_path: Some(path),
            },
        });
        let expected = part(case, "outcome");
        assert_eq!(outcome.error, Some(number(expected.get("error"))), "{name}");
        assert_eq!(
            outcome.iteration,
            number(expected.get("iteration")),
            "{name}"
        );
        replayed += 1;
    }
    assert_eq!(replayed, 11);
}

fn rows(creature: &JsonObject) -> Rows<'_> {
    let neurons = items(creature, "neurons").iter();
    let synapses = items(creature, "synapses").iter().map(fields);
    Rows {
        neurons: neurons
            .map(|neuron| optional_text(fields(neuron), "uuid"))
            .collect(),
        synapses: synapses
            .map(|synapse| Synapse {
                from: optional_text(synapse, "fromUUID"),
                to: optional_text(synapse, "toUUID"),
                role: optional_text(synapse, "type"),
            })
            .collect(),
    }
}

#[test]
fn synapse_tags_find_their_way_back_to_the_same_synapse() {
    let recorded = recorded();
    for (name, reordered) in [
        ("frozen_parts_and_metadata", false),
        ("worst_epoch_last_keeps_everything", true),
    ] {
        let case = named(&recorded, name);
        let creature = part(case, "creature");
        let best = text(part(case, "response"), "bestCreatureJson");
        let best = JsonValue::parse(best).expect("the best creature is JSON");
        let trained = fields(&best);
        let expected = items(part(part(case, "outcome"), "creature"), "synapses");

        let kept = trace::align(&rows(creature), &rows(trained)).synapses;
        assert_eq!(kept.len(), items(trained, "synapses").len(), "{name}");
        assert_eq!(kept.len(), expected.len(), "{name}");
        let input = items(creature, "synapses");
        let mut tagged = 0;
        for synapse in &kept {
            let tags = fields(&input[synapse.creature_row]).get("tags");
            assert_eq!(
                tags,
                fields(&expected[synapse.row]).get("tags"),
                "{name} row {}",
                synapse.row
            );
            tagged += usize::from(tags.is_some());
        }
        assert!(tagged > 0, "{name}");
        let moved = kept
            .iter()
            .any(|synapse| synapse.row != synapse.creature_row);
        assert_eq!(moved, reordered, "{name}");
    }
}

#[test]
fn a_run_stops_at_the_earlier_of_its_two_limits() {
    for (minutes, hard, expected) in [
        (Some(1.0), None, Some(61_000.0)),
        (Some(1.0), Some(500_000.0), Some(61_000.0)),
        (Some(2.0), Some(50_000.75), Some(50_000.0)),
        (Some(1.0), Some(1.0), Some(1.0)),
        (None, None, None),
    ] {
        let options = SettingsOptions {
            training_time_out_minutes: minutes,
            hard_deadline_ts: hard,
            ..SettingsOptions::default()
        };
        let request = request::build(Plan {
            records: 8.0,
            settings: settings::resolve(1000.5, &options),
            config: Config {
                disable_random_samples: true,
                learning_rate: 0.1,
                learning_rate_strategy: "fixed",
                learning_rate_decay: 0.95,
                normalise_gradients: false,
                maximum_bias_adjustment_scale: 1.0,
                maximum_weight_adjustment_scale: 1.0,
            },
            training_data: "/data",
            output_dir: "/out",
            trace_store: None,
            cost: "MSE",
            trainer: None,
            output_weights: None,
            drawn_seed: DRAWN_SEED,
            seed_override: None,
            step_scale_override: None,
            library: CAPABLE,
        });
        assert_eq!(request.deadline_epoch_ms, expected, "{minutes:?} {hard:?}");
    }
}

const DEADLINE: f64 = 1000.0;

/// Walks the finishing stages on a clock that only moves when the `slow` stage
/// finishes, at the time given with it. `copy_from` is the stage that finds a
/// compacted copy. Returns the stages started and how the walk ended.
fn walk(
    slow: Option<(&str, f64)>,
    synthetic: bool,
    copy_from: Option<&str>,
) -> (Vec<&'static str>, &'static str) {
    let mut now = 500.0;
    let mut after = "start";
    let mut compact = false;
    let mut started = Vec::new();
    loop {
        let expired = settings::is_past(now, DEADLINE);
        let next =
            finalisation::next(after, expired, synthetic, compact, false).expect("a known stage");
        if matches!(next, "finish" | "stopped") {
            return (started, next);
        }
        started.push(next);
        if let Some((_, finished)) = slow.filter(|&(stage, _)| stage == next) {
            now = finished;
        }
        compact = compact || copy_from == Some(next);
        after = next;
    }
}

#[test]
fn expiry_during_finalisation_starts_no_later_stage() {
    const ALL: [&str; 4] = ["exactZero", "compactUnused", "compactVariants", "validate"];
    for (stage, finished, copy_from, started, ending) in [
        ("exactZero", 1001.0, None, &ALL[..1], "stopped"),
        (
            "compactUnused",
            1001.0,
            Some("compactUnused"),
            &ALL[..2],
            "stopped",
        ),
        ("compactUnused", 1001.0, None, &ALL[..2], "stopped"),
        ("compactVariants", 1001.0, None, &ALL[..3], "stopped"),
        // Exactly at the deadline is still in time.
        ("compactVariants", 1000.0, None, &ALL[..], "finish"),
    ] {
        assert_eq!(
            walk(Some((stage, finished)), false, copy_from),
            (started.to_vec(), ending),
            "{stage} {finished} {copy_from:?}"
        );
    }
}

#[test]
fn a_run_in_time_finishes_every_stage() {
    for (synthetic, copy_from, started) in [
        (
            true,
            None,
            &[
                "prune",
                "exactZero",
                "compactUnused",
                "compactVariants",
                "validate",
            ][..],
        ),
        (
            false,
            None,
            &["exactZero", "compactUnused", "compactVariants", "validate"][..],
        ),
        (
            false,
            Some("compactUnused"),
            &["exactZero", "compactUnused", "validate"][..],
        ),
    ] {
        assert_eq!(
            walk(None, synthetic, copy_from),
            (started.to_vec(), "finish"),
            "{synthetic} {copy_from:?}"
        );
    }
}

/// A run the trainer stopped at its deadline.
fn timed_out(
    best_measure: BestMeasure,
    completed_epochs: f64,
    weights_changed: bool,
    carried_error: Option<f64>,
) -> Outcome {
    outcome::judge(&Run {
        carried_error,
        now: 1001.0,
        timeout_ts: DEADLINE,
        response: Response::Deadline {
            best_measure,
            completed_epochs,
            timed_out: true,
            weights_changed,
            phase: Some("epoch".to_string()),
        },
    })
}

#[test]
fn expiry_during_training_keeps_the_best_measured_weights() {
    let outcome = timed_out(BestMeasure::Full(0.25), 3.0, true, Some(0.9));
    assert_eq!(outcome.finalisation, Finalisation::Stopped);
    assert_eq!(outcome.error, Some(0.25));
    assert_eq!(outcome.iteration, 3.0);
}

#[test]
fn expiry_before_any_measurement_makes_no_error_up() {
    for (carried, error) in [(None, None), (Some(0.5), Some(0.5))] {
        let outcome = timed_out(BestMeasure::Unmeasured, 0.0, false, carried);
        assert_eq!(outcome.error, error, "{carried:?}");
        assert_eq!(outcome.finalisation, Finalisation::Input, "{carried:?}");
    }
}
