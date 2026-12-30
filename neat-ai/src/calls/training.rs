//! The `training.*` calls: their JSON, over [`crate::training`].

use std::collections::BTreeMap;
use std::collections::btree_map::Entry;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use neat_ai_backpropagation::system_epoch_ms;
use neat_core::creature_validate::ValidationFailure;
use neat_core::{JsonObject, JsonValue};

use super::{Request, no_such_call};
use crate::Error;
use crate::ffi::panic_message;
use crate::random;
use crate::training::finish::Finish;
use crate::training::outcome::{self, BestMeasure, Finalisation, Outcome, Response, Run};
use crate::training::refusal::{self, Ask, Candidacy};
use crate::training::request::{self, Config, Library, Plan, TrainRequest};
use crate::training::run;
use crate::training::settings::{self, Settings, SettingsOptions};
use crate::training::smaller::Smaller;
use crate::training::trace::{self, Rows, Synapse};
use crate::training::{dataset, finalisation, library};

type Answer = Vec<(&'static str, JsonValue)>;

pub(super) fn answer(call: &str, request: &Request) -> Result<Answer, Error> {
    match call {
        "training.dataset" => survey(request),
        "training.check" => {
            let found = refusal::check(&Ask {
                cost: request.text("cost")?,
                trainer: request.optional_text("trainer")?,
                candidacy: candidacy(request)?,
            });
            Ok(refused(found))
        }
        "training.settings" => resolve_settings(request),
        "training.run" => train(request),
        // The TypeScript package stopped making the calls below with Issue #4502 or
        // before. Older packages still do, and the tests below keep them working. They
        // go with version 1 of the contract.
        "training.start" => start(request.0.clone()),
        "training.take" => take(request.number("run")?),
        "training.libraryRefusal" => {
            let library = request.nested("library")?;
            let cost = request.text("cost")?;
            let list = |name| -> Result<Vec<&str>, Error> {
                library
                    .field(name, "a list of names", JsonValue::as_array)?
                    .iter()
                    .map(|v| {
                        v.as_str()
                            .ok_or_else(|| Error::invalid("capability names must be text"))
                    })
                    .collect()
            };
            let costs = list("costs")?;
            let weighted = list("weightedCosts")?;
            let refusal = library::refusal(
                library::Request {
                    cost,
                    frozen: request.optional_text("frozen")?,
                    frozen_min_version: request.text("frozenMinVersion")?,
                    trainer: request.optional_text("trainer")?,
                    output_weights: request.flag("outputWeights")?,
                },
                library::Capabilities {
                    costs: &costs,
                    weighted_costs: &weighted,
                    frozen: library.flag("frozen")?,
                    ordinary: library.flag("ordinary")?,
                    output_weights: library.flag("outputWeights")?,
                },
            );
            Ok(refused(refusal))
        }
        "training.grace" => {
            let tags = request.field("tags", "a list of tags", JsonValue::as_array)?;
            let mut remaining = Vec::new();
            let mut aged = Vec::new();
            for tag in tags {
                let tag = match tag {
                    JsonValue::Null => None,
                    JsonValue::String(value) => Some(value.as_str()),
                    _ => return Err(Error::invalid("grace tags must be text or null")),
                };
                remaining.push(JsonValue::Number(
                    crate::training::newborn_grace_remaining(tag) as f64,
                ));
                aged.push(match crate::training::age_newborn_grace(tag) {
                    crate::training::NewbornGraceAgeing::Keep => {
                        object(vec![("action", text("keep"))])
                    }
                    crate::training::NewbornGraceAgeing::Remove => {
                        object(vec![("action", text("remove"))])
                    }
                    crate::training::NewbornGraceAgeing::Set(value) => {
                        object(vec![("action", text("set")), ("value", text(&value))])
                    }
                });
            }
            Ok(vec![
                ("remaining", JsonValue::Array(remaining)),
                ("aged", JsonValue::Array(aged)),
            ])
        }
        "training.compactChoice" => {
            let safe = request.optional_text("safe")?;
            let aggressive = request.optional_text("aggressive")?;
            let choice = finalisation::compact_choice(
                safe,
                aggressive,
                request.optional_signed("safeScore")?,
                request.optional_signed("aggressiveScore")?,
            );
            Ok(vec![("choice", text(choice))])
        }
        "training.finalisationStep" => {
            let next = finalisation::next(
                request.text("after")?,
                request.flag("expired")?,
                request.flag("synthetic")?,
                request.flag("compact")?,
                request.flag("refused")?,
            )
            .ok_or_else(|| Error::invalid("unknown finalisation stage"))?;
            let age_compact = finalisation::age_compact(
                next,
                request.flag("compact")?,
                request.flag("compactWasAged")?,
            );
            Ok(vec![
                ("next", text(next)),
                ("ageCompact", JsonValue::Bool(age_compact)),
            ])
        }
        "training.refusal" => {
            let found = refusal::refusal(&candidacy(request)?);
            Ok(refused(
                found.map(|found| (found.reason(), found.message())),
            ))
        }
        "training.expired" => {
            let expired = settings::is_past(request.signed("now")?, request.signed("timeoutTS")?);
            Ok(vec![("expired", JsonValue::Bool(expired))])
        }
        "training.request" => {
            let library = request.nested("library")?;
            let library = Library {
                deadline: library.flag("deadline")?,
                target_error: library.flag("targetError")?,
            };
            let built = request::build(plan(request)?, request.text("outputDir")?, library);
            Ok(vec![("request", train_request(built))])
        }
        "training.outcome" => judge(request),
        "training.alignTrace" => align_trace(request),
        other => Err(no_such_call(other)),
    }
}

fn survey(request: &Request) -> Result<Answer, Error> {
    let found = dataset::survey(
        request.path("dataDir")?,
        request.number("recordBytes")? as u64,
    )?;
    Ok(match found {
        dataset::Survey::Found(size) => vec![
            ("files", JsonValue::Number(size.files as f64)),
            ("records", JsonValue::Number(size.records as f64)),
            (
                "draws",
                JsonValue::Number(
                    size.order_draws(request.optional_flag("disableRandomSamples")?) as f64,
                ),
            ),
        ],
        dataset::Survey::DirectoryMissing => missing(None),
        dataset::Survey::FileMissing(path) => missing(Some(&path)),
    })
}

/// `{"missing":"directory"}`, or `{"missing":"file","path":...}` for a `.bin`
/// file that vanished.
fn missing(file: Option<&Path>) -> Answer {
    match file {
        None => vec![("missing", text("directory"))],
        Some(path) => vec![
            ("missing", text("file")),
            ("path", text(&path.to_string_lossy())),
        ],
    }
}

fn candidacy<'a>(request: &Request<'a>) -> Result<Candidacy<'a>, Error> {
    let options = request.nested("options")?;
    Ok(Candidacy {
        forward_only: request.optional_flag("forwardOnly")?,
        dropout_rate: options.optional_signed("dropoutRate")?,
        gradient_orthogonalisation: options.optional_text("gradientOrthogonalisation")?,
        feedback_loop: options.optional_flag("feedbackLoop")?,
        sparse_ratio: options.optional_signed("sparseRatio")?,
    })
}

/// The `refusal`, which is null when there is none.
fn refused(refusal: Option<(&str, String)>) -> Answer {
    let refusal = refusal.map_or(JsonValue::Null, |(reason, message)| {
        object(vec![
            ("reason", text(reason)),
            ("message", JsonValue::String(message)),
        ])
    });
    vec![("refusal", refusal)]
}

/// Trains the `creature`. The answer has the best one found, unless the one given
/// is to be kept. With `finish` the training is finished too, and the answer has
/// the trace and the smaller copy as creatures of their own.
fn train(request: &Request) -> Result<Answer, Error> {
    if request.optional("finish").is_some() {
        return train_and_finish(request);
    }
    // Packages from before Issue #4502 finish the training themselves.
    let trained = run::train(
        request.object("creature")?,
        plan(request)?,
        carried_error(request)?,
        || system_epoch_ms() as f64,
    )?;
    let mut answer = outcome_fields(trained.outcome);
    let found = [("trace", trained.trace), ("creature", trained.creature)];
    answer.extend(
        found
            .into_iter()
            .filter_map(|(name, found)| Some((name, found?))),
    );
    Ok(answer)
}

fn train_and_finish(request: &Request) -> Result<Answer, Error> {
    let how = request.nested("finish")?;
    let how = Finish {
        try_connections: how.flag("syntheticSynapses")?,
        plank_constant: how.signed("plankConstant")?,
        feedback_loop: how.flag("feedbackLoop")?,
    };
    let complete = run::train_and_finish(
        request.object("creature")?,
        plan(request)?,
        carried_error(request)?,
        &how,
        &mut random::number,
        &|| system_epoch_ms() as f64,
    )?;
    let mut answer = outcome_fields(complete.outcome);
    answer.push(("trainedAt", JsonValue::Number(complete.trained_at)));
    let Some(finished) = complete.finished else {
        return Ok(answer);
    };
    let written = |creature: Result<String, _>| {
        let creature = creature.map_err(|cause: ValidationFailure| Error::Training(cause.message));
        Ok::<_, Error>(("creature", JsonValue::String(creature?)))
    };
    answer.push(written(finished.creature.to_json())?);
    let trace = written(finished.trace.to_trace_json())?;
    answer.push(("trace", object(vec![trace])));
    match finished.smaller {
        Smaller::Made(smaller) => {
            answer.push(("compact", object(vec![written(smaller.to_json())?])));
        }
        Smaller::Nothing => {}
        Smaller::Late => answer.push(("late", JsonValue::Bool(true))),
        Smaller::Refused(reason) => answer.push(("refused", JsonValue::String(reason))),
    }
    Ok(answer)
}

/// A run on a thread of its own.
struct Training {
    thread: JoinHandle<Result<Answer, Error>>,
    /// When its answer was last asked for.
    asked: Instant,
}

/// The number of the last run, and the runs not taken yet by their number.
static RUNS: Mutex<(u64, BTreeMap<u64, Training>)> = Mutex::new((0, BTreeMap::new()));

/// How long the answer of a run that is over waits for someone to ask for it. A
/// run is asked for every 50 ms, unless the worker that started it is busy or has
/// ended.
const KEPT: Duration = Duration::from_secs(600);

/// Starts `training.run` on a thread of its own and answers with its number.
///
/// The thread owns all that it reads and writes, so the worker that asked can end
/// in the meantime. Its run then goes on to its end or its deadline, and the next
/// start after [`KEPT`] drops its answer.
fn start(request: JsonObject) -> Result<Answer, Error> {
    let thread = thread::Builder::new()
        .name("training".to_string())
        .spawn(move || train(&Request(&request)))
        .map_err(|error| Error::Training(format!("no thread to train on: {error}")))?;
    let asked = Instant::now();
    let mut runs = RUNS.lock().unwrap_or_else(PoisonError::into_inner);
    drop_forgotten(&mut runs.1, asked);
    runs.0 += 1;
    let number = runs.0;
    runs.1.insert(number, Training { thread, asked });
    Ok(vec![("run", JsonValue::Number(number as f64))])
}

/// Drops the runs that are over and that nobody has asked for in a while.
fn drop_forgotten(runs: &mut BTreeMap<u64, Training>, now: Instant) {
    runs.retain(|_, run| !run.thread.is_finished() || now.duration_since(run.asked) < KEPT);
}

/// The answer of a run once it has one, and that it is `running` until then.
fn take(number: f64) -> Result<Answer, Error> {
    let mut runs = RUNS.lock().unwrap_or_else(PoisonError::into_inner);
    let Entry::Occupied(mut run) = runs.1.entry(number as u64) else {
        return Err(Error::invalid(format!("there is no training run {number}")));
    };
    if !run.get().thread.is_finished() {
        run.get_mut().asked = Instant::now();
        return Ok(vec![("running", JsonValue::Bool(true))]);
    }
    let run = run.remove();
    drop(runs);
    run.thread
        .join()
        .unwrap_or_else(|panic| Err(Error::Training(panic_message(panic.as_ref()).to_string())))
}

fn carried_error(request: &Request) -> Result<Option<f64>, Error> {
    Ok(outcome::carried_error(
        request.optional_text("errorTag")?,
        request.optional_text("untrainedErrorTag")?,
    ))
}

fn resolve_settings(request: &Request) -> Result<Answer, Error> {
    let options = request.nested("options")?;
    let settings = settings::resolve(
        request.signed("now")?,
        &SettingsOptions {
            iterations: options.optional_signed("iterations")?,
            target_error: options.optional_signed("targetError")?,
            training_sample_rate: options.optional_signed("trainingSampleRate")?,
            training_time_out_minutes: options.optional_signed("trainingTimeOutMinutes")?,
            hard_deadline_ts: options.optional_signed("hardDeadlineTS")?,
        },
    );
    Ok(vec![
        (
            "syntheticSynapses",
            JsonValue::Bool(options.optional_flag("syntheticSynapses")?),
        ),
        (
            "feedbackLoop",
            JsonValue::Bool(options.optional_flag("feedbackLoop")?),
        ),
        ("iterations", JsonValue::Number(settings.iterations)),
        ("targetError", JsonValue::Number(settings.target_error)),
        (
            "trainingSampleRate",
            JsonValue::Number(settings.training_sample_rate),
        ),
        ("timeoutTS", JsonValue::Number(settings.timeout_ts)),
    ])
}

fn plan<'a>(request: &Request<'a>) -> Result<Plan<'a>, Error> {
    let settings = request.nested("settings")?;
    let config = request.nested("config")?;
    let output_weights = request.optional_field("outputWeights", "a list of numbers", |value| {
        value.as_array()?.iter().map(JsonValue::as_number).collect()
    })?;
    Ok(Plan {
        records: request.number("records")?,
        settings: Settings {
            iterations: settings.signed("iterations")?,
            target_error: settings.signed("targetError")?,
            training_sample_rate: settings.signed("trainingSampleRate")?,
            timeout_ts: settings.signed("timeoutTS")?,
        },
        config: Config {
            disable_random_samples: config.optional_flag("disableRandomSamples")?,
            learning_rate: config.signed("learningRate")?,
            learning_rate_strategy: config.text("learningRateStrategy")?,
            learning_rate_decay: config.signed("learningRateDecay")?,
            normalise_gradients: config.flag("normaliseGradients")?,
            maximum_bias_adjustment_scale: config.signed("maximumBiasAdjustmentScale")?,
            maximum_weight_adjustment_scale: config.signed("maximumWeightAdjustmentScale")?,
        },
        training_data: request.text("trainingData")?,
        trace_store: request.optional_text("traceStore")?,
        cost: request.text("cost")?,
        trainer: request.optional_text("trainer")?,
        output_weights,
        drawn_seed: request.signed("drawnSeed")?,
        seed_override: request.optional_signed("seedOverride")?,
        step_scale_override: request.optional_signed("stepScaleOverride")?,
    })
}

/// The request as the trainer reads it. The extras are left out when unset, as
/// a trainer that lacks one refuses it even when null.
fn train_request(request: TrainRequest) -> JsonValue {
    let number = JsonValue::Number;
    let mut fields = vec![
        ("trainingData", text(request.training_data)),
        ("outputDir", text(request.output_dir)),
        ("epochs", number(request.epochs)),
        (
            "maxRecords",
            request.max_records.map_or(JsonValue::Null, number),
        ),
        ("seed", number(request.seed)),
        (
            "disableRandomSamples",
            JsonValue::Bool(request.disable_random_samples),
        ),
        ("learningRate", number(request.learning_rate)),
        ("learningRateStrategy", text(request.learning_rate_strategy)),
        ("learningRateDecay", number(request.learning_rate_decay)),
        (
            "normaliseGradients",
            JsonValue::Bool(request.normalise_gradients),
        ),
        (
            "maximumBiasAdjustmentScale",
            number(request.maximum_bias_adjustment_scale),
        ),
        (
            "maximumWeightAdjustmentScale",
            number(request.maximum_weight_adjustment_scale),
        ),
        ("stepScale", number(request.step_scale)),
        (
            "traceStore",
            request.trace_store.map_or(JsonValue::Null, text),
        ),
    ];
    if let Some(deadline) = request.deadline_epoch_ms {
        fields.push(("deadlineEpochMs", number(deadline)));
    }
    if let Some(cost) = request.cost {
        fields.push(("cost", text(cost)));
    }
    if request.ordinary {
        fields.push(("variational", object(vec![("mode", text("ordinary"))])));
    }
    if let Some(weights) = request.output_weights {
        let weights = weights.into_iter().map(number).collect();
        fields.push(("outputWeights", JsonValue::Array(weights)));
    }
    if let Some(target_error) = request.target_error {
        fields.push(("targetError", number(target_error)));
    }
    object(fields)
}

fn judge(request: &Request) -> Result<Answer, Error> {
    let response = request.nested("response")?;
    let response = if request.flag("deadlineCapable")? {
        deadline_response(&response)?
    } else {
        Response::Legacy {
            best_mse: response.optional_signed("bestMse")?,
            epochs: response.signed("epochs")?,
            journal_path: response.optional_text("journalPath")?.map(PathBuf::from),
        }
    };
    let outcome = outcome::judge(&Run {
        carried_error: carried_error(request)?,
        now: request.signed("now")?,
        timeout_ts: request.signed("timeoutTS")?,
        response,
    });
    Ok(outcome_fields(outcome))
}

fn deadline_response(response: &Request) -> Result<Response, Error> {
    let present = ["bestMeasure", "completedEpochs", "timedOut"];
    if present.iter().any(|name| response.optional(name).is_none()) {
        return Err(Error::invalid(
            "native trainer response is missing a deadline field (bestMeasure, completedEpochs or timedOut)",
        ));
    }
    let measure = response.nested("bestMeasure")?;
    let best_measure = match measure.text("kind")? {
        "full" => BestMeasure::Full(measure.signed("mse")?),
        "partial" => BestMeasure::Partial,
        "unmeasured" => BestMeasure::Unmeasured,
        other => {
            return Err(Error::invalid(format!(
                "there is no 'kind' of measure called '{other}'"
            )));
        }
    };
    // Only a run that was stopped has a `timeout`.
    let stopped = response.optional_field("timeout", "an object", JsonValue::as_object)?;
    let stopped = stopped.map(Request);
    let (mut weights_changed, mut phase) = (false, None);
    if let Some(stopped) = stopped {
        weights_changed = stopped.optional_flag("weightsChanged")?;
        phase = stopped.optional_text("phase")?.map(str::to_string);
    }
    Ok(Response::Deadline {
        best_measure,
        completed_epochs: response.signed("completedEpochs")?,
        timed_out: response.flag("timedOut")?,
        weights_changed,
        phase,
    })
}

fn outcome_fields(outcome: Outcome) -> Answer {
    let finalisation = match outcome.finalisation {
        Finalisation::Input => "input",
        Finalisation::Stopped => "stopped",
        Finalisation::Full => "full",
    };
    let mut fields = vec![
        ("iteration", JsonValue::Number(outcome.iteration)),
        (
            "error",
            outcome.error.map_or(JsonValue::Null, JsonValue::Number),
        ),
        ("timedOut", JsonValue::Bool(outcome.timed_out)),
        ("finalisation", text(finalisation)),
    ];
    if let Some(measure) = outcome.best_measure {
        fields.push(("bestMeasure", text(measure.kind())));
    }
    if let Some(note) = outcome.note {
        fields.push(("note", JsonValue::String(note)));
    }
    fields
}

fn align_trace(request: &Request) -> Result<Answer, Error> {
    let kept = trace::align(&rows(request, "creature")?, &rows(request, "trace")?);
    let neurons = kept.neurons.into_iter().map(|kept| {
        object(vec![
            ("row", JsonValue::Number(kept.row as f64)),
            ("creatureRow", JsonValue::Number(kept.creature_row as f64)),
        ])
    });
    let synapses = kept.synapses.into_iter().map(|kept| {
        object(vec![
            ("row", JsonValue::Number(kept.row as f64)),
            ("creatureRow", JsonValue::Number(kept.creature_row as f64)),
            ("untyped", JsonValue::Bool(kept.untyped)),
        ])
    });
    Ok(vec![
        ("neurons", JsonValue::Array(neurons.collect())),
        ("synapses", JsonValue::Array(synapses.collect())),
    ])
}

/// The rows of the creature or trace named `name`.
fn rows<'a>(request: &Request<'a>, name: &str) -> Result<Rows<'a>, Error> {
    let rows = request.nested(name)?;
    let list = |name: &str| rows.field(name, "a list", JsonValue::as_array);
    let neurons = list("neurons")?.iter().map(|uuid| match uuid {
        JsonValue::Null => Ok(None),
        JsonValue::String(uuid) => Ok(Some(uuid.as_str())),
        _ => Err(Error::invalid(
            "the request needs text or null in 'neurons'",
        )),
    });
    let synapses = list("synapses")?.iter().map(|synapse| {
        let synapse = synapse
            .as_object()
            .map(Request)
            .ok_or_else(|| Error::invalid("the request needs objects in 'synapses'"))?;
        Ok(Synapse {
            from: synapse.optional_text("fromUUID")?,
            to: synapse.optional_text("toUUID")?,
            role: synapse.optional_text("type")?,
        })
    });
    Ok(Rows {
        neurons: neurons.collect::<Result<_, Error>>()?,
        synapses: synapses.collect::<Result<_, Error>>()?,
    })
}

fn text(value: &str) -> JsonValue {
    JsonValue::String(value.to_string())
}

fn object(fields: Vec<(&str, JsonValue)>) -> JsonValue {
    let fields = fields
        .into_iter()
        .map(|(name, value)| (name.to_string(), value));
    JsonValue::Object(JsonObject::from_pairs(fields))
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::Path;
    use std::thread;
    use std::time::{Duration, Instant};

    use super::super::answer;
    use super::{KEPT, Training, drop_forgotten, missing, object};
    use crate::js_text::compact;

    fn check(request: &str, expected: &str) {
        assert_eq!(answer(request).as_deref(), Ok(expected), "{request}");
    }

    fn refused(request: &str, expected: &str) {
        let error = answer(request).expect_err(request);
        assert_eq!(error.to_string(), expected, "{request}");
    }

    #[test]
    fn dataset_counts_or_says_it_is_missing() {
        let folder = tempfile::tempdir().expect("a temporary folder");
        std::fs::write(folder.path().join("a.bin"), [0; 17]).expect("a file");
        let dir = folder.path().to_str().expect("UTF-8");
        check(
            &format!(r#"{{"call":"training.dataset","dataDir":"{dir}","recordBytes":8}}"#),
            r#"{"files":1,"records":2,"draws":1}"#,
        );
        check(
            &format!(
                r#"{{"call":"training.dataset","dataDir":"{dir}","recordBytes":8,"disableRandomSamples":true}}"#
            ),
            r#"{"files":1,"records":2,"draws":0}"#,
        );
        check(
            &format!(r#"{{"call":"training.dataset","dataDir":"{dir}/none","recordBytes":8}}"#),
            r#"{"missing":"directory"}"#,
        );
    }

    #[test]
    fn a_vanished_file_is_missing_with_its_path() {
        assert_eq!(
            compact(&object(missing(Some(Path::new("B-2026.bin"))))),
            r#"{"missing":"file","path":"B-2026.bin"}"#
        );
    }

    #[test]
    fn refusal_names_the_reason_or_null() {
        check(
            r#"{"call":"training.refusal","forwardOnly":true,"options":{"dropoutRate":null}}"#,
            r#"{"refusal":null}"#,
        );
        check(
            r#"{"call":"training.refusal","forwardOnly":true,"options":{"dropoutRate":0.5}}"#,
            r#"{"refusal":{"reason":"DROPOUT","message":"dropout (dropoutRate 0.5) is not supported"}}"#,
        );
    }

    #[test]
    fn settings_answer_in_milliseconds() {
        check(
            r#"{"call":"training.settings","now":1000,"options":{"trainingTimeOutMinutes":1,"hardDeadlineTS":null}}"#,
            r#"{"syntheticSynapses":false,"feedbackLoop":false,"iterations":2,"targetError":0.05,"trainingSampleRate":1,"timeoutTS":61000}"#,
        );
        check(
            r#"{"call":"training.settings","now":1000,"options":{"trainingTimeOutMinutes":-1}}"#,
            r#"{"syntheticSynapses":false,"feedbackLoop":false,"iterations":2,"targetError":0.05,"trainingSampleRate":1,"timeoutTS":0}"#,
        );
    }

    #[test]
    fn finalisation_ages_only_a_compacted_lineage_that_has_not_spent_its_round() {
        for (compact, already_aged, age) in [
            (true, false, true),
            (true, true, false),
            (false, false, false),
        ] {
            check(
                &format!(
                    r#"{{"call":"training.finalisationStep","after":"validate","expired":false,"synthetic":false,"compact":{compact},"refused":false,"compactWasAged":{already_aged}}}"#
                ),
                &format!(r#"{{"next":"finish","ageCompact":{age}}}"#),
            );
        }
    }

    #[test]
    fn setup_preserves_explicit_structural_options() {
        check(
            r#"{"call":"training.settings","now":1000,"options":{"syntheticSynapses":true,"feedbackLoop":true}}"#,
            r#"{"syntheticSynapses":true,"feedbackLoop":true,"iterations":2,"targetError":0.05,"trainingSampleRate":1,"timeoutTS":0}"#,
        );
    }

    #[test]
    fn expired_only_after_the_timeout() {
        for (now, timeout_ts, expired) in
            [(1000, 0, false), (1000, 1000, false), (1001, 1000, true)]
        {
            check(
                &format!(r#"{{"call":"training.expired","now":{now},"timeoutTS":{timeout_ts}}}"#),
                &format!(r#"{{"expired":{expired}}}"#),
            );
        }
    }

    #[test]
    fn check_names_what_the_trainer_cannot_take() {
        const ASKED: &str = r#""call":"training.check","forwardOnly":true,"options":{}"#;
        for (asked, refusal) in [
            (r#""cost":"MSE""#, "null"),
            (
                r#""cost":"MSE","trainer":"variational""#,
                r#"{"reason":"VARIATIONAL","message":"trainer variational is not supported; it must be ordinary"}"#,
            ),
        ] {
            check(
                &format!("{{{ASKED},{asked}}}"),
                &format!(r#"{{"refusal":{refusal}}}"#),
            );
        }
        refused(
            &format!("{{{ASKED}}}"),
            "the request needs text named 'cost'",
        );
    }

    const DOUBLER: &str = r#"{"input":1,"output":1,"forwardOnly":true,"semanticVersion":"4.0.0","neurons":[{"type":"output","uuid":"output-0","squash":"IDENTITY","bias":0}],"synapses":[{"fromUUID":"input-0","toUUID":"output-0","weight":1.5}]}"#;

    /// A run of `iterations` on records whose output is twice their input.
    fn run(iterations: f64, timeout: u64) -> Result<String, crate::Error> {
        with_run("training.run", iterations, timeout, answer)
    }

    fn with_run<T>(call: &str, iterations: f64, timeout: u64, ask: impl Fn(&str) -> T) -> T {
        let folder = tempfile::tempdir().expect("a temporary folder");
        let records: Vec<u8> = [0.25_f32, 0.5, -0.5, -1.0, 1.0, 2.0]
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        std::fs::write(folder.path().join("a.bin"), records).expect("a file");
        let dir = folder.path().to_str().expect("UTF-8");
        ask(&format!(
            "{}\n{DOUBLER}",
            format_args!(
                r#"{{"call":"{call}","records":3,"settings":{{"iterations":{iterations},"targetError":0,"trainingSampleRate":1,"timeoutTS":{timeout}}},"config":{{"disableRandomSamples":true,"learningRate":0.1,"learningRateStrategy":"fixed","learningRateDecay":0.95,"normaliseGradients":false,"maximumBiasAdjustmentScale":1,"maximumWeightAdjustmentScale":1}},"trainingData":"{dir}","cost":"MSE","drawnSeed":1,"errorTag":"0.5"}}"#
            )
        ))
    }

    #[test]
    fn run_answers_with_the_trained_creature_on_its_own_line() {
        let answered = run(3.0, 0).expect("trained");
        let (outcome, creature) = answered.split_once('\n').expect("two lines");
        assert!(
            outcome.contains(r#""timedOut":false,"finalisation":"full","bestMeasure":"full""#),
            "{outcome}"
        );
        assert!(creature.contains(r#""uuid":"output-0""#), "{creature}");
        assert!(!creature.contains(r#""weight":1.5}"#), "{creature}");
    }

    #[test]
    fn run_leaves_the_creature_out_when_the_one_given_is_kept() {
        let answered = run(3.0, 1).expect("stopped");
        assert!(
            answered.contains(r#""error":0.5,"timedOut":true,"finalisation":"input""#),
            "{answered}"
        );
        assert!(!answered.contains("output-0"), "{answered}");
    }

    #[test]
    fn a_run_that_is_to_be_finished_gives_all_three_creatures() {
        let finish = |timeout| {
            with_run("training.run", 3.0, timeout, |request| {
                let how = r#","finish":{"syntheticSynapses":false,"plankConstant":1e-7,"feedbackLoop":false},"records":3"#;
                answer(&request.replace(r#","records":3"#, how)).expect("trained")
            })
        };
        let answered = finish(0);
        let lines: Vec<_> = answered.split('\n').collect();
        assert!(
            lines[0].contains(r#""finalisation":"full""#),
            "{}",
            lines[0]
        );
        assert!(lines[0].contains(r#""trainedAt":"#), "{}", lines[0]);
        assert!(lines[0].contains(r#""trace":{}"#), "{}", lines[0]);
        assert_eq!(lines.len(), 3, "there is nothing to take out: {answered}");
        assert!(lines[1..].iter().all(|line| line.contains("output-0")));

        // A run with no time to train keeps the creature that it was given.
        let kept = finish(1);
        assert!(kept.contains(r#""finalisation":"input""#), "{kept}");
        assert!(!kept.contains("output-0"), "{kept}");
    }

    /// Starts a run and waits for its answer.
    fn start(iterations: f64) -> Result<String, crate::Error> {
        with_run("training.start", iterations, 0, |request| {
            let started = answer(request).expect("started");
            let number = started.strip_prefix(r#"{"run":"#).expect("a number");
            let take = format!(r#"{{"call":"training.take","run":{number}"#);
            loop {
                let answered = answer(&take);
                if answered.as_deref() != Ok(r#"{"running":true}"#) {
                    refused(
                        &take,
                        &format!("there is no training run {}", number.trim_end_matches('}')),
                    );
                    return answered;
                }
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
        })
    }

    #[test]
    fn a_run_on_its_own_thread_answers_the_same_and_only_once() {
        assert_eq!(start(3.0).expect("trained"), run(3.0, 0).expect("trained"));
        let error = start(1.5).expect_err("no such count");
        assert_eq!(
            error.to_string(),
            "training needs a whole number of 0 or more as its iterations, not 1.5"
        );
    }

    #[test]
    fn the_answer_of_a_run_that_nobody_asks_for_is_dropped_after_a_while() {
        let now = Instant::now();
        let (end, ended) = std::sync::mpsc::channel::<()>();
        let over = |asked| {
            let thread = thread::spawn(|| Ok(Vec::new()));
            while !thread.is_finished() {
                thread::sleep(Duration::from_millis(1));
            }
            Training { thread, asked }
        };
        let going = Training {
            thread: thread::spawn(move || {
                ended.recv().ok();
                Ok(Vec::new())
            }),
            asked: now,
        };
        let mut runs = BTreeMap::from([(1, over(now)), (2, over(now + KEPT)), (3, going)]);

        drop_forgotten(&mut runs, now);
        assert_eq!(runs.len(), 3);
        drop_forgotten(&mut runs, now + KEPT);
        assert_eq!(runs.keys().copied().collect::<Vec<_>>(), [2, 3]);

        end.send(()).expect("the run still goes on");
        let going = runs.remove(&3).expect("the run that goes on");
        assert!(going.thread.join().expect("no panic").is_ok());
    }

    #[test]
    fn run_refuses_part_of_an_iteration() {
        let error = run(1.5, 0).expect_err("no such count");
        assert!(matches!(error, crate::Error::Invalid(_)), "{error:?}");
        assert_eq!(
            error.to_string(),
            "training needs a whole number of 0 or more as its iterations, not 1.5"
        );
    }

    const PLAN: &str = r#""call":"training.request","records":10,"settings":{"iterations":2,"targetError":0.05,"trainingSampleRate":1,"timeoutTS":9000.5},"config":{"disableRandomSamples":true,"learningRate":0.1,"learningRateStrategy":"warm_restart","learningRateDecay":0.9,"normaliseGradients":false,"maximumBiasAdjustmentScale":2,"maximumWeightAdjustmentScale":3},"trainingData":"/d","outputDir":"/o","drawnSeed":5"#;

    const SENT: &str = r#""trainingData":"/d","outputDir":"/o","epochs":2,"maxRecords":null,"seed":1,"disableRandomSamples":true,"learningRate":0.1,"learningRateStrategy":"warmRestart","learningRateDecay":0.9,"normaliseGradients":false,"maximumBiasAdjustmentScale":2,"maximumWeightAdjustmentScale":3,"stepScale":0.01,"traceStore":null"#;

    #[test]
    fn request_leaves_the_extras_out_or_puts_them_in() {
        check(
            &format!(
                r#"{{{PLAN},"cost":"MSE","library":{{"deadline":false,"targetError":false}}}}"#
            ),
            &format!(r#"{{"request":{{{SENT}}}}}"#),
        );
        check(
            &format!(
                r#"{{{PLAN},"cost":"MAE","trainer":"ordinary","outputWeights":[1,0.5],"library":{{"deadline":true,"targetError":true}}}}"#
            ),
            &format!(
                r#"{{"request":{{{SENT},"deadlineEpochMs":9000,"cost":"MAE","variational":{{"mode":"ordinary"}},"outputWeights":[1,0.5],"targetError":0.05}}}}"#
            ),
        );
    }

    const OUTCOME: &str = r#""call":"training.outcome","errorTag":"0.5","now":10,"timeoutTS":0"#;

    #[test]
    fn outcome_reads_both_kinds_of_answer() {
        check(
            &format!(
                r#"{{{OUTCOME},"deadlineCapable":true,"response":{{"bestMeasure":{{"kind":"unmeasured"}},"completedEpochs":0,"timedOut":true,"timeout":{{"phase":"load","weightsChanged":false}}}}}}"#
            ),
            r#"{"iteration":1,"error":0.5,"timedOut":true,"finalisation":"input","bestMeasure":"unmeasured","note":"stopped by the native deadline (phase load, 0 epoch(s), weights changed: false, best measure: unmeasured); error carried from the pre-training error (0.5, the error or untrained-error tag); returning the input creature"}"#,
        );
        check(
            &format!(
                r#"{{{OUTCOME},"deadlineCapable":false,"response":{{"bestMse":null,"epochs":0}}}}"#
            ),
            r#"{"iteration":1,"error":null,"timedOut":false,"finalisation":"full"}"#,
        );
    }

    #[test]
    fn a_partial_measures_figure_is_never_the_error() {
        const ANSWERED: &str = r#""deadlineCapable":true,"response":{"bestMeasure":{"kind":"partial","mse":123.456,"records":40},"completedEpochs":0,"timedOut":true,"timeout":{"phase":"baselineEvaluation","weightsChanged":false}}"#;
        check(
            &format!(r#"{{{OUTCOME},{ANSWERED}}}"#),
            r#"{"iteration":1,"error":0.5,"timedOut":true,"finalisation":"input","bestMeasure":"partial","note":"stopped by the native deadline (phase baselineEvaluation, 0 epoch(s), weights changed: false, best measure: partial); error carried from the pre-training error (0.5, the error or untrained-error tag); returning the input creature"}"#,
        );
        check(
            &format!(r#"{{"call":"training.outcome","now":10,"timeoutTS":0,{ANSWERED}}}"#),
            r#"{"iteration":1,"error":null,"timedOut":true,"finalisation":"input","bestMeasure":"partial","note":"stopped by the native deadline (phase baselineEvaluation, 0 epoch(s), weights changed: false, best measure: partial); error is NaN (no finite pre-training error tag or untrained-error tag); returning the input creature"}"#,
        );
    }

    #[test]
    fn outcome_refuses_a_missing_deadline_field() {
        let fields = [
            r#""bestMeasure":{"kind":"partial"}"#,
            r#""completedEpochs":1"#,
            r#""timedOut":false"#,
        ];
        for missing in 0..fields.len() {
            let mut kept = fields.to_vec();
            kept.remove(missing);
            refused(
                &format!(
                    r#"{{{OUTCOME},"deadlineCapable":true,"response":{{{}}}}}"#,
                    kept.join(",")
                ),
                "native trainer response is missing a deadline field (bestMeasure, completedEpochs or timedOut)",
            );
        }
    }

    #[test]
    fn align_trace_answers_with_rows() {
        check(
            r#"{"call":"training.alignTrace","creature":{"neurons":["a"],"synapses":[{"fromUUID":"a","toUUID":"b"}]},"trace":{"neurons":[null,"a"],"synapses":[{"fromUUID":"a","toUUID":"b","type":"positive"}]}}"#,
            r#"{"neurons":[{"row":1,"creatureRow":0}],"synapses":[{"row":0,"creatureRow":0,"untyped":true}]}"#,
        );
    }

    #[test]
    fn a_field_of_the_wrong_kind_is_named() {
        refused(
            r#"{"call":"training.refusal","forwardOnly":true,"options":{"sparseRatio":"1"}}"#,
            "the request needs a number named 'sparseRatio'",
        );
        refused(
            r#"{"call":"training.refusal","forwardOnly":1,"options":{}}"#,
            "the request needs true or false named 'forwardOnly'",
        );
        refused(
            r#"{"call":"training.expired"}"#,
            "the request needs a number named 'now'",
        );
        refused(
            r#"{"call":"training.nothing"}"#,
            "there is no call named 'training.nothing'",
        );
    }

    #[test]
    fn grace_answers_for_each_tag_in_turn() {
        check(
            r#"{"call":"training.grace","tags":[null,"","abc","-4","1","2","4294967296"]}"#,
            r#"{"remaining":[0,0,0,0,1,2,4294967295],"aged":[{"action":"keep"},{"action":"keep"},{"action":"remove"},{"action":"remove"},{"action":"remove"},{"action":"set","value":"1"},{"action":"set","value":"4294967294"}]}"#,
        );
        refused(
            r#"{"call":"training.grace","tags":["1",2]}"#,
            "grace tags must be text or null",
        );
    }

    #[test]
    fn compact_choice_reads_each_score_under_its_own_name() {
        for (scores, choice) in [
            (r#""safeScore":1,"aggressiveScore":2"#, "aggressive"),
            (r#""safeScore":2,"aggressiveScore":1"#, "safe"),
            (r#""safeScore":null,"aggressiveScore":null"#, "safe"),
        ] {
            check(
                &format!(
                    r#"{{"call":"training.compactChoice","safe":"a","aggressive":"b",{scores}}}"#
                ),
                &format!(r#"{{"choice":"{choice}"}}"#),
            );
        }
        check(
            r#"{"call":"training.compactChoice","safe":null,"aggressive":null,"safeScore":null,"aggressiveScore":null}"#,
            r#"{"choice":"none"}"#,
        );
    }

    #[test]
    fn library_refusal_names_the_reason_or_null() {
        const ASKED: &str = r#""call":"training.libraryRefusal","cost":"MAE","frozen":null,"frozenMinVersion":"0.1.70","trainer":null,"outputWeights":true"#;
        const FLAGS: &str = r#""frozen":false,"ordinary":false,"outputWeights":true"#;
        check(
            &format!(
                r#"{{{ASKED},"library":{{"costs":["MSE","MAE"],"weightedCosts":["MAE"],{FLAGS}}}}}"#
            ),
            r#"{"refusal":null}"#,
        );
        check(
            &format!(
                r#"{{{ASKED},"library":{{"costs":["MSE","MAE"],"weightedCosts":["RMSE"],{FLAGS}}}}}"#
            ),
            r#"{"refusal":{"reason":"OUTPUT_WEIGHTS","message":"trainDir runs only on the Rust trainer (libneat_ai_backpropagation), and the loaded library cannot apply outputWeights with cost MAE (it weights only RMSE). Update NEAT-AI-Backpropagation to a release with the outputWeights capability."}}"#,
        );
        refused(
            &format!(r#"{{{ASKED},"library":{{"costs":[1],"weightedCosts":[],{FLAGS}}}}}"#),
            "capability names must be text",
        );
    }
}
