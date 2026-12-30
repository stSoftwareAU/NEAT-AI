//! One training run, by the trainer of NEAT-AI-Backpropagation in this process.

use std::borrow::Cow;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

use neat_ai_backpropagation::ffi::{AbiLearningRateStrategy, MeasureReport, TrainAbiRequest};
use neat_ai_backpropagation::variational::{VariationalMode, VariationalOptions};
use neat_ai_backpropagation::{TimeoutPhase, TrainCost, ffi};
use neat_core::{JsonObject, JsonValue};

use super::finish::{self, Finish, Finished};
use super::outcome::{self, BestMeasure, Finalisation, Outcome, Response, Run};
use super::refusal::COSTS;
use super::request::{self, Library, Plan, TrainRequest};
use super::settings::is_past;
use super::trace::{Rows, Synapse, align};
use crate::Error;
use crate::js_text::compact;

/// What a run comes to.
#[derive(Debug, Clone, PartialEq)]
pub struct Trained {
    /// The error to record, and how the run is to be finished.
    pub outcome: Outcome,
    /// The best creature found, or `None` when the one given is to be kept.
    pub creature: Option<JsonValue>,
    /// The trace of the best epoch, when the plan has somewhere to keep traces.
    pub trace: Option<JsonValue>,
}

/// Trains `creature` as `plan` says. `carried_error` is the error it had before,
/// and `now` reads the time once the training is over.
pub fn train(
    creature: &JsonObject,
    plan: Plan,
    carried_error: Option<f64>,
    now: impl FnOnce() -> f64,
) -> Result<Trained, Error> {
    let folder = tempfile::Builder::new()
        .prefix("neat-ai-training-")
        .tempdir()
        .map_err(|cause| Error::file(&std::env::temp_dir(), "make a folder in", &cause))?;
    let timeout_ts = plan.settings.timeout_ts;
    let request = request::build(plan, "", Library::BUILT_IN);
    let answer = ffi::train(&TrainAbiRequest {
        creature_json: compact(&JsonValue::Object(creature.clone())),
        output_dir: folder.path().to_path_buf(),
        ..engine_request(request)?
    })
    .map_err(Error::Training)?;

    let stopped = answer.timeout;
    let outcome = outcome::judge(&Run {
        carried_error,
        now: now(),
        timeout_ts,
        response: Response::Deadline {
            best_measure: match answer.best_measure {
                MeasureReport::Full { mse, .. } => BestMeasure::Full(mse),
                MeasureReport::Partial { .. } => BestMeasure::Partial,
                MeasureReport::Unmeasured => BestMeasure::Unmeasured,
            },
            completed_epochs: answer.completed_epochs as f64,
            timed_out: answer.timed_out,
            weights_changed: stopped.is_some_and(|stopped| stopped.weights_changed),
            phase: stopped.map(|stopped| phase_name(stopped.phase)),
        },
    });
    let read = |text: &str| {
        let mut trained = JsonValue::parse(text)
            .map_err(|cause| Error::Training(format!("the trainer's answer: {cause}")))?;
        carry_synapse_tags(creature, &mut trained);
        Ok(trained)
    };
    let trained = (outcome.finalisation != Finalisation::Input)
        .then(|| read(&answer.best_creature_json))
        .transpose()?;
    let trace = answer.best_trace_path.map(|path| {
        let text = fs::read_to_string(&path).map_err(|cause| Error::file(&path, "read", &cause))?;
        read(&text)
    });
    Ok(Trained {
        outcome,
        creature: trained,
        trace: trace.transpose()?,
    })
}

/// What a run comes to once it is finished.
#[derive(Debug, Clone)]
pub struct Complete {
    /// The error to record, and how the run was finished.
    pub outcome: Outcome,
    /// When the trainer was done, in milliseconds since the Unix epoch.
    pub trained_at: f64,
    /// What it gives back, or `None` when the creature given is to be kept.
    pub finished: Option<Finished>,
}

/// Trains `creature` as [`train`] does, and then finishes the training.
///
/// `draw` gives numbers from 0 up to 1.
pub fn train_and_finish(
    creature: &JsonObject,
    plan: Plan,
    carried_error: Option<f64>,
    how: &Finish,
    draw: &mut dyn FnMut() -> f64,
    now: &dyn Fn() -> f64,
) -> Result<Complete, Error> {
    let timeout_ts = plan.settings.timeout_ts;
    let (given, tried) = if how.try_connections {
        let (creature, tried) = finish::with_connections(creature)?;
        (Cow::Owned(creature), tried)
    } else {
        (Cow::Borrowed(creature), HashSet::new())
    };
    let trained = train(&given, plan, carried_error, now)?;
    let trained_at = now();
    let stopped = trained.outcome.finalisation == Finalisation::Stopped;
    let expired = || stopped || is_past(now(), timeout_ts);
    let finished = trained.creature.map(|creature| {
        let trace = trained.trace.as_ref();
        finish::finish(&creature, trace, &tried, how, draw, &expired)
    });
    Ok(Complete {
        outcome: trained.outcome,
        trained_at,
        finished: finished.transpose()?,
    })
}

/// `request` in the trainer's own terms, less the creature and the folder.
fn engine_request(request: TrainRequest) -> Result<TrainAbiRequest, Error> {
    let max_records = request
        .max_records
        .map(|records| whole("maxRecords", records));
    let deadline = request.deadline_epoch_ms;
    let deadline = deadline.map(|deadline| whole("deadlineEpochMs", deadline));
    Ok(TrainAbiRequest {
        training_data: PathBuf::from(request.training_data),
        epochs: whole("iterations", request.epochs)?,
        max_records: max_records.transpose()?,
        seed: whole("seed", request.seed)?,
        disable_random_samples: request.disable_random_samples,
        learning_rate: request.learning_rate,
        learning_rate_strategy: match request.learning_rate_strategy {
            "fixed" => AbiLearningRateStrategy::Fixed,
            "decay" => AbiLearningRateStrategy::Decay,
            "adaptive" => AbiLearningRateStrategy::Adaptive,
            "warmRestart" => AbiLearningRateStrategy::WarmRestart,
            other => {
                return Err(Error::invalid(format!(
                    "there is no learning rate strategy called '{other}'"
                )));
            }
        },
        learning_rate_decay: request.learning_rate_decay,
        normalise_gradients: request.normalise_gradients,
        maximum_bias_adjustment_scale: request.maximum_bias_adjustment_scale,
        maximum_weight_adjustment_scale: request.maximum_weight_adjustment_scale,
        step_scale: request.step_scale,
        trace_store: request.trace_store.map(PathBuf::from),
        deadline_epoch_ms: deadline.transpose()?,
        cost: match request.cost {
            None => TrainCost::Mse,
            Some(name) => COSTS
                .into_iter()
                .find(|cost| cost.as_str() == name)
                .ok_or_else(|| Error::invalid(format!("the trainer has no cost {name}")))?,
        },
        output_weights: request
            .output_weights
            .map(|weights| weights.into_iter().map(|weight| weight as f32).collect()),
        target_error: request.target_error,
        variational: VariationalOptions {
            mode: request.ordinary.then_some(VariationalMode::Ordinary),
            ..VariationalOptions::default()
        },
        ..TrainAbiRequest::default()
    })
}

fn whole(name: &str, number: f64) -> Result<u64, Error> {
    let whole = number as u64;
    if whole as f64 == number {
        Ok(whole)
    } else {
        Err(Error::invalid(format!(
            "training needs a whole number of 0 or more as its {name}, not {number}"
        )))
    }
}

fn phase_name(phase: TimeoutPhase) -> String {
    let name = serde_json::to_value(phase).ok();
    let name = name.as_ref().and_then(serde_json::Value::as_str);
    name.unwrap_or("unknown").to_string()
}

/// Puts the tags of `creature`'s synapses on the same ones of `trained`. The
/// trainer leaves them out, and the tags of a synapse say whether an edit has
/// been made already. Tags that the trainer did give are kept.
fn carry_synapse_tags(creature: &JsonObject, trained: &mut JsonValue) {
    let tags: Vec<_> = objects(creature, "synapses")
        .map(|synapse| synapse.and_then(|synapse| synapse.get("tags")))
        .collect();
    if tags.iter().all(Option::is_none) {
        return;
    }
    let JsonValue::Object(trained) = trained else {
        return;
    };
    let kept = align(&rows(creature), &rows(trained)).synapses;
    let Some(JsonValue::Array(synapses)) = trained.get_mut("synapses") else {
        return;
    };
    for kept in kept {
        if let (JsonValue::Object(synapse), Some(tags)) =
            (&mut synapses[kept.row], tags[kept.creature_row])
            && matches!(synapse.get("tags"), None | Some(JsonValue::Null))
        {
            synapse.insert("tags", tags.clone());
        }
    }
}

fn rows(creature: &JsonObject) -> Rows<'_> {
    fn text<'a>(row: Option<&'a JsonObject>, name: &str) -> Option<&'a str> {
        row?.get(name)?.as_str()
    }
    Rows {
        neurons: objects(creature, "neurons")
            .map(|neuron| text(neuron, "uuid"))
            .collect(),
        synapses: objects(creature, "synapses")
            .map(|synapse| Synapse {
                from: text(synapse, "fromUUID"),
                to: text(synapse, "toUUID"),
                role: text(synapse, "type"),
            })
            .collect(),
    }
}

fn objects<'a>(
    creature: &'a JsonObject,
    name: &str,
) -> impl Iterator<Item = Option<&'a JsonObject>> {
    let list = creature.get(name).and_then(JsonValue::as_array);
    let list = list.unwrap_or_default();
    list.iter().map(JsonValue::as_object)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn creature(tags: &str) -> JsonValue {
        let creature = format!(
            r#"{{"neurons":[{{"uuid":"output-0"}}],
                "synapses":[{{"fromUUID":"input-0","toUUID":"output-0","weight":1{tags}}}]}}"#
        );
        JsonValue::parse(&creature).expect("a creature")
    }

    #[test]
    fn the_tags_that_the_trainer_gives_a_synapse_are_kept() {
        let given = creature(r#","tags":[{"name":"a","value":"given"}]"#);
        let JsonValue::Object(given) = &given else {
            panic!("not an object")
        };
        let own = creature(r#","tags":[{"name":"a","value":"trained"}]"#);
        let mut trained = own.clone();
        carry_synapse_tags(given, &mut trained);
        assert_eq!(trained, own);

        let mut without = creature("");
        carry_synapse_tags(given, &mut without);
        assert_eq!(without, JsonValue::Object(given.clone()));
    }
}
