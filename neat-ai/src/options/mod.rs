//! The options of an evolution run: what a caller gave, checked, with every
//! default filled in.
//!
//! [`seed`] comes first, because the source of random numbers has to exist
//! before [`resolve`] can draw from it.

mod agree;
mod config;
mod environment;
mod episodes;
mod rules;
mod scorer;
mod value;

pub use config::*;
pub use environment::Environment;
pub use episodes::EpisodeOptions;
pub use scorer::RustScorer;
pub use value::Value;
pub(crate) use value::parse_number;

use config::Settled;
use rules::{Rule, count, number, text};

use crate::Error;
use crate::error::Refusal;

/// What the options hang on besides what the caller gave.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Host {
    /// The machine's processor cores.
    pub cores: u64,
    /// The environment variables.
    pub env: Environment,
    /// Whether the whole program runs its extra checks.
    pub debug: bool,
}

/// The settings to run with, and what the caller should be told.
#[derive(Debug, Clone, PartialEq)]
pub struct Resolved {
    /// Every setting.
    pub config: EvolveConfig,
    /// What was changed or passed over, a sentence each.
    pub warnings: Vec<String>,
}

/// The seed asked for, if there is one.
///
/// # Errors
/// [`Error::Option`] when it is no seed, or the options hold one that NEAT-AI
/// no longer has.
pub fn seed(options: &Value) -> Result<Option<f64>, Error> {
    refuse_removed(options)?;
    let seed = options.get("seed");
    if seed.is_nullish() {
        return Ok(None);
    }
    number("Seed", 0.0).min(0.0).read(seed).map(Some)
}

/// The settings that `options` come to on `host`.
///
/// `random` gives numbers from 0 up to 1. It is asked once for the way parents
/// are chosen, when `selection` is left out, and once for `globalBreedingRate`.
///
/// # Errors
/// [`Error::Option`] for the first option that cannot be used.
pub fn resolve(
    options: &Value,
    host: &Host,
    random: &mut dyn FnMut() -> f64,
) -> Result<Resolved, Error> {
    refuse_removed(options)?;
    let mut warnings = Vec::new();
    let squash_budget = SquashBudget::read(options.get("squashBudget"))?;
    let selection = selection(options.get("selection"), random)?;
    let (threads, worker_thread_cap) = workers(options, host, &mut warnings)?;
    let population_size = count("Population Size", 50, 2).read(options.get("populationSize"))?;
    let cost_name = text("costName")(options.get("costName"))?;
    let (analysis_budget, warning) = host.env.analysis_budget();
    warnings.extend(warning);
    let config = EvolveConfig::read(
        options,
        &Settled {
            given: options,
            host,
            selection,
            squash_budget,
            threads,
            worker_thread_cap,
            population_size,
            cost_name: cost_name.unwrap_or_else(|| "MSE".to_string()),
            breeding_draw: random(),
            analysis_budget,
        },
    )?;
    agree::check(&config)?;
    Ok(Resolved { config, warnings })
}

/// Options that NEAT-AI once had, and why each is gone. Passing over one would
/// leave its caller believing that it still works.
const REMOVED: [(&str, &str); 13] = [
    (
        "predictiveCoding",
        "predictive coding was removed from NEAT-AI; drop the option",
    ),
    ("evolutionControl", SURROGATE),
    ("preSelection", SURROGATE),
    (
        "evaluationArchive",
        "the evaluation archive was removed from NEAT-AI; drop the option",
    ),
    (
        "trainingGainLog",
        "the training-gain log was removed from NEAT-AI; drop the option",
    ),
    (
        "randomImmigrants",
        "random-immigrant injection was removed from NEAT-AI; drop the option",
    ),
    (
        "adaptivePopulation",
        "adaptive population sizing was removed from NEAT-AI; drop the option",
    ),
    (
        "trainingBatchSize",
        "the Rust trainer has no mini-batch size option, so this option was removed from NEAT-AI \
         (Issue #4240); drop the option",
    ),
    (
        "sparseRatio",
        "the Rust trainer updates every neuron, so this option was removed from NEAT-AI (Issue \
         #4240); drop the option",
    ),
    (
        "discoveryReplayMaxPairwise",
        "replay does not try pairs of changes, so this option was removed from NEAT-AI (Issue \
         #4592); drop the option",
    ),
    (
        "discoveryReplayMaxTriples",
        "replay does not try triples of changes, so this option was removed from NEAT-AI (Issue \
         #4592); drop the option",
    ),
    (
        "outputRanges",
        "the penalty for outputs out of range was removed from NEAT-AI (Issue #3863); drop the \
         option",
    ),
    (
        "customCost",
        "the caller-supplied cost module was removed from NEAT-AI; use a built-in costName \
         (optionally with outputWeights) and drop the option",
    ),
];
const SURROGATE: &str = "the surrogate experiment (evolution control and offspring pre-selection) \
                         was removed from NEAT-AI; drop the option";

fn refuse_removed(options: &Value) -> Result<(), Error> {
    match REMOVED.iter().find(|(name, _)| options.has(name)) {
        Some((name, why)) => Err(Error::option(Refusal::Removed, format!("{name}: {why}"))),
        None => Ok(()),
    }
}

/// How parents are chosen. Left out, it is drawn for each run, so that runs
/// explore in different ways.
fn selection(value: &Value, random: &mut dyn FnMut() -> f64) -> Result<String, Error> {
    const WAYS: [&str; 3] = ["FITNESS_PROPORTIONATE", "TOURNAMENT", "POWER"];
    if value.is_nullish() {
        let draw = random();
        let way = usize::from(draw >= 0.33) + usize::from(draw >= 0.66);
        return Ok(WAYS[way].to_string());
    }
    match value.as_text().filter(|name| WAYS.contains(name)) {
        Some(name) => Ok(name.to_string()),
        None => Err(Error::option(
            Refusal::OutOfRange,
            format!(
                "selection must be one of {}, got: {}",
                WAYS.join(", "),
                value.shown()
            ),
        )),
    }
}

/// How many workers run at once, and the memory that holds them to it.
fn workers(
    options: &Value,
    host: &Host,
    warnings: &mut Vec<String>,
) -> Result<(u64, WorkerThreadCap), Error> {
    let threads = count("Threads", host.cores.saturating_add(2), 1);
    let mut threads: u64 = threads.read(options.get("threads"))?;
    let mut cap = WorkerThreadCap::read(options.get("workerThreadCap"), host.env.worker_memory())?;
    let memory = cap.max_memory_mb;
    if memory <= 0.0 {
        return Ok((threads, cap));
    }
    let worker = cap.estimated_memory_per_worker_mb;
    if worker > memory {
        warnings.push(format!(
            "[NEAT-AI] Clamping estimatedMemoryPerWorkerMB from {} to {} so one worker fits the \
             envelope",
            value::number(worker),
            value::number(memory)
        ));
        cap.estimated_memory_per_worker_mb = memory;
    }
    let worker = cap.estimated_memory_per_worker_mb;
    let fit = (memory / worker).floor() as u64;
    if fit < threads {
        warnings.push(format!(
            "[NEAT-AI] Worker thread count capped from {threads} to {fit} based on memory budget \
             (maxMemoryMB: {}, estimatedMemoryPerWorkerMB: {})",
            value::number(memory),
            value::number(worker)
        ));
        threads = fit;
    }
    Ok((threads, cap))
}
