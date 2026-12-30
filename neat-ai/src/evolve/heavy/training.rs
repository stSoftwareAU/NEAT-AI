//! Trains a creature of the population while the generations go on.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use neat_ai_backpropagation::system_epoch_ms;
use neat_core::training_config::{TrainingConfig, TrainingOptions};
use neat_core::{Creature, JsonObject, JsonValue, LearningRateStrategy as Strategy, Tags};

use crate::Error;
use crate::colour::{Colours, Style};
use crate::discovery::log::{Level, Log};
use crate::discovery::scoring::score_of;
use crate::evolve::corpus::Corpus;
use crate::evolve::last_eight;
use crate::evolve::member::Member;
use crate::evolve::regressions::Effect;
use crate::evolve::results::Trained;
use crate::identity::identity;
use crate::js_text::{indented, number, parse_float};
use crate::options::{Environment, EvolveConfig};
use crate::random::Numbers;
use crate::training::finish::Finish;
use crate::training::outcome::{BestMeasure, Finalisation, Outcome, carried_error};
use crate::training::refusal::{self, Ask, Candidacy};
use crate::training::request::{Config, Plan};
use crate::training::run::train_and_finish;
use crate::training::settings::{self, SettingsOptions};
use crate::training::smaller::Smaller;
use crate::tuning::{Scored, StepSize, Tuner};

#[cfg(test)]
mod tests;

/// How often a training goes through its records.
const ITERATIONS: f64 = 2.0;
/// Errors as close as this are the same, whatever their size.
const LEAST_NOISE: f64 = 1e-7;
/// And so are errors as close as this share of the first.
const NOISE: f64 = 1e-6;
/// The folder that a creature is kept in while it trains, to look into a training
/// that hangs.
const CAPTURE_FOLDER: &str = "NEAT_AI_TRAINING_TASK_CAPTURE_DIR";

/// How a run trains.
#[derive(Debug, Clone)]
pub(super) struct Trainer {
    pub config: Arc<EvolveConfig>,
    pub corpus: Arc<Corpus>,
    pub environment: Arc<Environment>,
    pub colours: Colours,
}

/// One training to do.
#[derive(Debug, Clone)]
pub(super) struct Order {
    /// The creature, with its score.
    pub source: Member,
    /// When the training is out of time, in milliseconds since the Unix epoch.
    pub deadline: Option<f64>,
    /// When the run is.
    pub end: Option<f64>,
    /// For what the training draws.
    pub seed: Option<u32>,
}

/// What one training came to.
#[derive(Debug)]
pub(super) struct Lesson {
    pub trained: Trained,
    /// What it did to the creature, when that can be told.
    pub effect: Option<Effect>,
}

impl Trainer {
    /// Whether these creatures can be trained at all.
    ///
    /// # Errors
    ///
    /// When they can't, and why.
    pub(super) fn check(&self, forward_only: bool, outputs: usize) -> Result<(), Error> {
        let config = &self.config;
        let refused = refusal::check(&Ask {
            cost: &config.cost_name,
            trainer: None,
            candidacy: Candidacy {
                forward_only,
                dropout_rate: None,
                gradient_orthogonalisation: None,
                feedback_loop: config.feedback_loop,
                sparse_ratio: None,
            },
        });
        if let Some((_, why)) = refused {
            return Err(Error::Training(format!(
                "the trainer cannot take these creatures: {why}"
            )));
        }
        let weights = config.output_weights.as_ref().map(Vec::len);
        match weights.filter(|&weights| weights != outputs) {
            Some(weights) => Err(Error::Training(format!(
                "there are {weights} output weights for {outputs} outputs"
            ))),
            None => Ok(()),
        }
    }

    /// Trains the creature of `order`, and then tries smaller and larger steps the
    /// same way. It says that it `is_trained` in between, as only the training has a
    /// deadline. Once `stop` says yes, it ends with what it has.
    ///
    /// # Errors
    ///
    /// When it can't be trained, or came out with no error to trust.
    pub(super) fn train(
        &self,
        order: &Order,
        is_trained: &dyn Fn(),
        stop: &dyn Fn() -> bool,
        log: &mut Log,
    ) -> Result<Lesson, Error> {
        let started = system_epoch_ms();
        let uuid = order.source.uuid();
        let (source, id) = (order.source.creature(), last_eight(uuid));
        self.check(source.structure().forward_only, source.structure().output)?;

        let capture = self.capture(id, source, log);
        let numbers = Numbers::new(order.seed);
        let run = self.run(order, id, &numbers, log);
        is_trained();
        if let Some(capture) = capture {
            capture.remove(log);
        }
        let Run {
            outcome,
            creature,
            trace,
            compact,
        } = run?;
        let Some(error) = outcome.error.filter(|error| error.is_finite()) else {
            return Err(Error::Training(format!(
                "the training {id} came to no error that can be trusted"
            )));
        };
        let mut lesson = Lesson {
            trained: Trained {
                id: id.to_owned(),
                error,
                ms: 0.0,
                creature,
                backtracked: None,
                forward: None,
                compact,
            },
            effect: None,
        };
        if outcome.timed_out {
            let measure = outcome.best_measure.map_or("unknown", BestMeasure::kind);
            log.info(format!(
                "Training {id} stopped by its deadline (best measure: {measure}); the returned \
                 weights go through the normal evaluation"
            ));
        }
        if !outcome.timed_out || matches!(outcome.best_measure, Some(BestMeasure::Full(_))) {
            lesson.effect = self.tune(order, &mut lesson.trained, &numbers, stop, log)?;
        }
        lesson.trained.ms = system_epoch_ms().saturating_sub(started) as f64;
        if let Some(folder) = &self.config.trace_store
            && let Err(cause) = write_trace(Path::new(folder), &trace)
        {
            log.say(
                Level::Error,
                format!("Training trace persistence failed for {id}: {cause}"),
            );
        }
        Ok(lesson)
    }

    /// Trains by the trainer of NEAT-AI-Backpropagation.
    fn run(&self, order: &Order, id: &str, numbers: &Numbers, log: &mut Log) -> Result<Run, Error> {
        let config = &self.config;
        let mut creature = order.source.creature().clone();
        let error = order.source.tag("error").unwrap_or("NaN").to_owned();
        let score = order.source.score().unwrap_or(f64::NAN);
        let tags = creature.tags_mut();
        *tags = Tags::default();
        tags.set("untrained-error", &error);
        tags.set("untrained-score", &number(score));

        let settings = settings::resolve(
            system_epoch_ms() as f64,
            &SettingsOptions {
                iterations: Some(ITERATIONS),
                target_error: Some(config.target_error),
                training_sample_rate: Some(config.training_sample_rate),
                training_time_out_minutes: None,
                hard_deadline_ts: order.deadline,
            },
        );
        let chosen = TrainingConfig::new(
            &TrainingOptions {
                disable_random_samples: Some(config.disable_random_samples),
                maximum_bias_adjustment_scale: Some(config.maximum_bias_adjustment_scale),
                maximum_weight_adjustment_scale: Some(config.maximum_weight_adjustment_scale),
                ..TrainingOptions::default()
            },
            || numbers.next(),
        );
        let folder = fs::canonicalize(&self.corpus.folder)
            .map_err(|cause| Error::file(&self.corpus.folder, "read the folder", cause))?;
        let folder = folder.to_string_lossy();
        let plan = Plan {
            records: self.corpus.records as f64,
            settings,
            config: Config {
                disable_random_samples: chosen.disable_random_samples,
                learning_rate: chosen.learning_rate,
                learning_rate_strategy: strategy_name(&chosen),
                learning_rate_decay: chosen.learning_rate_decay,
                normalise_gradients: chosen.normalise_gradients,
                maximum_bias_adjustment_scale: chosen.maximum_bias_adjustment_scale,
                maximum_weight_adjustment_scale: chosen.maximum_weight_adjustment_scale,
            },
            training_data: &folder,
            trace_store: config.trace_store.as_deref(),
            cost: &config.cost_name,
            trainer: None,
            output_weights: config.output_weights.clone(),
            drawn_seed: f64::from(numbers.step_seed().unwrap_or(1)),
            seed_override: self.environment.number("NEAT_AI_BACKPROP_SEED"),
            step_scale_override: self.environment.number("NEAT_AI_BACKPROP_STEP_SCALE"),
        };
        let how = Finish {
            try_connections: false,
            plank_constant: chosen.plank_constant,
            feedback_loop: config.feedback_loop,
        };
        let done = train_and_finish(
            &as_object(&creature)?,
            plan,
            carried_error(None, Some(&error)),
            &how,
            &mut || numbers.next(),
            &|| system_epoch_ms() as f64,
        )?;

        let task = self.name(id);
        if let Some(note) = &done.outcome.note {
            log.info(format!("{task} {note}"));
        }
        let Some(finished) = done.finished else {
            return Ok(Run {
                outcome: done.outcome,
                trace: creature.clone(),
                creature,
                compact: None,
            });
        };
        let compact = match finished.smaller {
            Smaller::Made(smaller) => Some(*smaller),
            Smaller::Nothing => None,
            Smaller::Late => {
                if done.outcome.finalisation == Finalisation::Full {
                    log.info(format!(
                        "{task} deadline passed during finalisation; returning the trained weights \
                         without a compacted copy"
                    ));
                }
                None
            }
            Smaller::Refused(why) => {
                log.warn(format!(
                    "[training-compaction] task={id} request refused; retaining trained result \
                     without compacted copy: {why}"
                ));
                None
            }
        };
        Ok(Run {
            outcome: done.outcome,
            creature: finished.creature,
            trace: finished.trace,
            compact,
        })
    }

    /// Goes from the creature's weights towards those it was `trained` to, once less
    /// far and once further. Says what the training did to the creature, unless it was
    /// stopped before that is clear.
    fn tune(
        &self,
        order: &Order,
        trained: &mut Trained,
        numbers: &Numbers,
        stop: &dyn Fn() -> bool,
        log: &mut Log,
    ) -> Result<Option<Effect>, Error> {
        let before_text = order.source.tag("error").unwrap_or("NaN");
        let before = parse_float(before_text).unwrap_or(f64::NAN);
        let effect = effect(trained.error, before);
        let higher = || {
            let (task, error) = (self.name(&trained.id), number(trained.error));
            format!("{task} caused a higher error of {error} from {before_text}")
        };
        if effect == Effect::Regression {
            log.warn(higher());
        }

        let config = &self.config;
        let is_over = || order.end.is_some_and(|end| system_epoch_ms() as f64 >= end);
        let stop = || stop() || is_over();
        let source = Scored {
            creature: order.source.creature().clone(),
            score: order.source.score().unwrap_or(f64::NAN),
        };
        let result = Scored {
            score: score_of(&trained.creature, trained.error, config.cost_of_growth)?,
            creature: trained.creature.clone(),
        };
        let step = StepSize {
            min: config.quantum_step.min_step,
            max: config.quantum_step.max_step,
            error_scale: config.quantum_step.error_scale,
        };
        let mut tuner = Tuner::new(source, config.feedback_loop, step);
        let untrained = trained
            .creature
            .tags()
            .get("untrained-error")
            .map(str::to_owned);
        let mut turn = |backtrack, variant: &str| {
            let random = &mut || numbers.next();
            let found = tuner.improve(&result, 1, backtrack, random, &stop)?;
            Ok::<_, Error>(found.into_iter().next().map(|mut creature| {
                let tags = creature.tags_mut();
                tags.set("trainID", &trained.id);
                tags.set("trainVariant", variant);
                if let Some(untrained) = &untrained {
                    tags.set("untrained-error", untrained);
                }
                creature
            }))
        };
        let (backtracked, forward) = (turn(true, "overshot")?, turn(false, "undershot")?);
        let is_better = backtracked.is_some() || forward.is_some();
        let effect = match effect {
            _ if is_better => Some(Effect::Improvement),
            Effect::Regression if stop() => None,
            Effect::Regression => {
                log.warn(format!("{} and no tuning", higher()));
                Some(effect)
            }
            _ => Some(effect),
        };
        (trained.backtracked, trained.forward) = (backtracked, forward);
        Ok(effect)
    }

    fn name(&self, id: &str) -> String {
        format!("Training {}", self.colours.paint(Style::Blue, id))
    }

    /// Keeps the creature in the folder for those that train, if there is one.
    fn capture(&self, id: &str, creature: &Creature, log: &mut Log) -> Option<Capture> {
        let folder = self.environment.text(CAPTURE_FOLDER)?;
        let path = Path::new(folder).join(format!("training-task-{id}.json"));
        let text = creature.to_json().map_err(|cause| cause.message);
        let written =
            text.and_then(|text| fs::write(&path, text).map_err(|cause| cause.to_string()));
        match written {
            Ok(()) => Some(Capture(path)),
            Err(cause) => {
                let path = path.display();
                log.warn(format!(
                    "[training-capture] cannot write {path}: {cause} — a hang on task {id} will \
                     not be reproducible offline (#4022)"
                ));
                None
            }
        }
    }
}

/// What the trainer made.
struct Run {
    outcome: Outcome,
    creature: Creature,
    trace: Creature,
    compact: Option<Creature>,
}

/// The file with a creature that trains.
struct Capture(PathBuf);

impl Capture {
    fn remove(self, log: &mut Log) {
        let Err(cause) = fs::remove_file(&self.0) else {
            return;
        };
        if cause.kind() != std::io::ErrorKind::NotFound {
            let path = self.0.display();
            log.warn(format!(
                "[training-capture] cannot remove {path}: {cause} — it will be reported as a hung \
                 task it is not (#4022)"
            ));
        }
    }
}

/// What a training did that changed the error from `before` to `after`.
fn effect(after: f64, before: f64) -> Effect {
    let noise = (before.abs() * NOISE).max(LEAST_NOISE);
    if !before.is_finite() || before - after > noise {
        Effect::Improvement
    } else if after - before > noise {
        Effect::Regression
    } else {
        Effect::NoChange
    }
}

fn strategy_name(config: &TrainingConfig) -> &'static str {
    match config.learning_rate_strategy {
        Strategy::Fixed => "fixed",
        Strategy::Decay => "decay",
        Strategy::Adaptive => "adaptive",
        Strategy::WarmRestart => "warmRestart",
    }
}

fn as_object(creature: &Creature) -> Result<JsonObject, Error> {
    let text = creature.to_json();
    let text = text.map_err(|cause| Error::Training(cause.message))?;
    match JsonValue::parse(&text) {
        Ok(JsonValue::Object(object)) => Ok(object),
        _ => Err(Error::Training("the creature is no JSON object".to_owned())),
    }
}

fn write_trace(folder: &Path, trace: &Creature) -> Result<(), Error> {
    let text = trace.to_trace_json();
    let text = text.map_err(|cause| Error::Training(cause.message))?;
    let value = JsonValue::parse(&text);
    let value = value.map_err(|cause| Error::Training(cause.to_string()))?;
    fs::create_dir_all(folder).map_err(|cause| Error::file(folder, "make the folder", cause))?;
    let path = folder.join(format!("{}.json", identity(trace)));
    fs::write(&path, indented(&value, 1)).map_err(|cause| Error::file(&path, "write", cause))
}
