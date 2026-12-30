//! The request the trainer is given, but for the creature.

use super::settings::Settings;
use crate::js_text::trim;

/// The part of the backpropagation configuration that the trainer takes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Config<'a> {
    /// Whether records are taken in order rather than drawn.
    pub disable_random_samples: bool,
    /// The first learning rate.
    pub learning_rate: f64,
    /// How the learning rate changes, by its TypeScript name.
    pub learning_rate_strategy: &'a str,
    /// What the learning rate is multiplied by.
    pub learning_rate_decay: f64,
    /// Whether gradients are normalised.
    pub normalise_gradients: bool,
    /// The most a bias may move.
    pub maximum_bias_adjustment_scale: f64,
    /// The most a weight may move.
    pub maximum_weight_adjustment_scale: f64,
}

/// What a trainer can do beyond the basics.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Library {
    /// It stops itself at a deadline.
    pub deadline: bool,
    /// It stops at a target error.
    pub target_error: bool,
}

impl Library {
    /// The trainer that this library has inside it.
    pub const BUILT_IN: Self = Self {
        deadline: true,
        target_error: true,
    };
}

/// What a request is built from.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan<'a> {
    /// How many records the training data holds.
    pub records: f64,
    /// The settings of the run.
    pub settings: Settings,
    /// The backpropagation configuration.
    pub config: Config<'a>,
    /// The folder of training data.
    pub training_data: &'a str,
    /// Where the trainer keeps traces, when asked for.
    pub trace_store: Option<&'a str>,
    /// The name of the cost.
    pub cost: &'a str,
    /// The trainer asked for by name.
    pub trainer: Option<&'a str>,
    /// A weight for each output.
    pub output_weights: Option<Vec<f64>>,
    /// A random seed the caller drew, for when nothing else settles it.
    pub drawn_seed: f64,
    /// A seed set by hand. A negative one is ignored.
    pub seed_override: Option<f64>,
    /// A step scale set by hand. One of zero or less is ignored.
    pub step_scale_override: Option<f64>,
}

/// A request, as the trainer reads it.
#[derive(Debug, Clone, PartialEq)]
pub struct TrainRequest<'a> {
    /// The folder of training data.
    pub training_data: &'a str,
    /// The folder the trainer writes to.
    pub output_dir: &'a str,
    /// Epochs to train.
    pub epochs: f64,
    /// The most records to use, or `None` for all of them.
    pub max_records: Option<f64>,
    /// The seed for choosing records.
    pub seed: f64,
    /// Whether records are taken in order rather than drawn.
    pub disable_random_samples: bool,
    /// The first learning rate.
    pub learning_rate: f64,
    /// How the learning rate changes, by the trainer's name.
    pub learning_rate_strategy: &'a str,
    /// What the learning rate is multiplied by.
    pub learning_rate_decay: f64,
    /// Whether gradients are normalised.
    pub normalise_gradients: bool,
    /// The most a bias may move.
    pub maximum_bias_adjustment_scale: f64,
    /// The most a weight may move.
    pub maximum_weight_adjustment_scale: f64,
    /// How much of each step is taken.
    pub step_scale: f64,
    /// Where traces are kept.
    pub trace_store: Option<&'a str>,
    /// When to stop, for a trainer that can.
    pub deadline_epoch_ms: Option<f64>,
    /// The cost, when it is not the trainer's default.
    pub cost: Option<&'a str>,
    /// Whether the ordinary trainer was asked for.
    pub ordinary: bool,
    /// A weight for each output.
    pub output_weights: Option<Vec<f64>>,
    /// The error to stop at, for a trainer that can.
    pub target_error: Option<f64>,
}

/// The request for `plan`, for a trainer that can do what `library` says and
/// writes to `output_dir`.
pub fn build<'a>(plan: Plan<'a>, output_dir: &'a str, library: Library) -> TrainRequest<'a> {
    let Settings {
        iterations,
        target_error,
        training_sample_rate: rate,
        timeout_ts,
    } = plan.settings;
    let config = plan.config;
    TrainRequest {
        training_data: plan.training_data,
        output_dir,
        epochs: iterations,
        max_records: (rate < 1.0).then(|| (plan.records * rate).ceil().max(1.0)),
        seed: match plan.seed_override {
            Some(seed) if seed >= 0.0 => seed.floor(),
            _ if config.disable_random_samples => 1.0,
            _ => plan.drawn_seed,
        },
        disable_random_samples: config.disable_random_samples,
        learning_rate: config.learning_rate,
        learning_rate_strategy: match config.learning_rate_strategy {
            "warm_restart" => "warmRestart",
            other => other,
        },
        learning_rate_decay: config.learning_rate_decay,
        normalise_gradients: config.normalise_gradients,
        maximum_bias_adjustment_scale: config.maximum_bias_adjustment_scale,
        maximum_weight_adjustment_scale: config.maximum_weight_adjustment_scale,
        step_scale: match plan.step_scale_override {
            Some(scale) if scale > 0.0 => scale.min(1.0),
            _ => 0.01,
        },
        trace_store: plan.trace_store.map(trim).filter(|store| !store.is_empty()),
        deadline_epoch_ms: (library.deadline && timeout_ts > 0.0).then(|| timeout_ts.floor()),
        // MSE is the trainer's default, so a trainer without costs takes it.
        cost: Some(plan.cost).filter(|&cost| cost != "MSE"),
        ordinary: plan.trainer == Some("ordinary"),
        output_weights: plan.output_weights,
        target_error: library.target_error.then_some(target_error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> Plan<'static> {
        Plan {
            records: 1000.0,
            settings: Settings {
                iterations: 3.0,
                target_error: 0.05,
                training_sample_rate: 1.0,
                timeout_ts: 0.0,
            },
            config: Config {
                disable_random_samples: false,
                learning_rate: 0.1,
                learning_rate_strategy: "fixed",
                learning_rate_decay: 0.9,
                normalise_gradients: true,
                maximum_bias_adjustment_scale: 2.0,
                maximum_weight_adjustment_scale: 3.0,
            },
            training_data: "/data",
            trace_store: None,
            cost: "MSE",
            trainer: None,
            output_weights: None,
            drawn_seed: 4000.0,
            seed_override: None,
            step_scale_override: None,
        }
    }

    #[test]
    fn a_plain_plan_leaves_the_extras_out() {
        let expected = TrainRequest {
            training_data: "/data",
            output_dir: "/out",
            epochs: 3.0,
            max_records: None,
            seed: 4000.0,
            disable_random_samples: false,
            learning_rate: 0.1,
            learning_rate_strategy: "fixed",
            learning_rate_decay: 0.9,
            normalise_gradients: true,
            maximum_bias_adjustment_scale: 2.0,
            maximum_weight_adjustment_scale: 3.0,
            step_scale: 0.01,
            trace_store: None,
            deadline_epoch_ms: None,
            cost: None,
            ordinary: false,
            output_weights: None,
            target_error: None,
        };
        assert_eq!(build(plan(), "/out", Library::default()), expected);
    }

    #[test]
    fn each_extra_goes_in_when_there_is_one() {
        let mut full = plan();
        full.config.learning_rate_strategy = "warm_restart";
        full.settings.timeout_ts = 5000.75;
        full.trace_store = Some("  /traces\n");
        full.cost = "MAE";
        full.trainer = Some("ordinary");
        full.output_weights = Some(vec![1.0, 0.5]);
        let request = build(full, "/out", Library::BUILT_IN);
        assert_eq!(request.learning_rate_strategy, "warmRestart");
        assert_eq!(request.deadline_epoch_ms, Some(5000.0));
        assert_eq!(request.trace_store, Some("/traces"));
        assert_eq!(request.cost, Some("MAE"));
        assert!(request.ordinary);
        assert_eq!(request.output_weights, Some(vec![1.0, 0.5]));
        assert_eq!(request.target_error, Some(0.05));
    }

    #[test]
    fn a_deadline_needs_a_time_and_a_trainer_that_takes_it() {
        for (deadline, timeout_ts) in [(false, 5000.0), (true, 0.0)] {
            let mut plan = plan();
            plan.settings.timeout_ts = timeout_ts;
            let library = Library {
                deadline,
                target_error: false,
            };
            plan.trace_store = Some(" \t ");
            plan.trainer = Some("other");
            let request = build(plan, "/out", library);
            assert_eq!(request.deadline_epoch_ms, None);
            assert_eq!(request.trace_store, None);
            assert!(!request.ordinary);
        }
    }

    #[test]
    fn a_sample_rate_below_one_caps_the_records() {
        for (records, rate, expected) in [
            (1000.0, 1.0, None),
            (3.0, 0.0001, Some(1.0)),
            (0.0, 0.5, Some(1.0)),
            (10.0, 0.25, Some(3.0)),
        ] {
            let mut plan = plan();
            plan.records = records;
            plan.settings.training_sample_rate = rate;
            assert_eq!(
                build(plan, "/out", Library::default()).max_records,
                expected,
                "{records} {rate}"
            );
        }
    }

    #[test]
    fn the_seed_comes_from_the_override_then_the_order_then_the_draw() {
        for (seed_override, in_order, expected) in [
            (Some(0.0), true, 0.0),
            (Some(7.9), false, 7.0),
            (Some(-1.0), false, 4000.0),
            (Some(-1.0), true, 1.0),
            (None, true, 1.0),
            (None, false, 4000.0),
        ] {
            let mut plan = plan();
            plan.seed_override = seed_override;
            plan.config.disable_random_samples = in_order;
            assert_eq!(
                build(plan, "/out", Library::default()).seed,
                expected,
                "{seed_override:?} {in_order}"
            );
        }
    }

    #[test]
    fn the_step_scale_is_at_most_one() {
        for (scale_override, expected) in [
            (None, 0.01),
            (Some(0.0), 0.01),
            (Some(-2.0), 0.01),
            (Some(0.5), 0.5),
            (Some(1.0), 1.0),
            (Some(4.0), 1.0),
        ] {
            let mut plan = plan();
            plan.step_scale_override = scale_override;
            assert_eq!(
                build(plan, "/out", Library::default()).step_scale,
                expected,
                "{scale_override:?}"
            );
        }
    }
}
