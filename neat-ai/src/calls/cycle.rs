//! The call that improves one creature, from the search to the caches.

use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use neat_core::training_data::find_bin_files;
use neat_core::{JsonObject, JsonValue};
use rust_scorer::cost::CostKind;

use super::search::{control, search, tell, usage};
use super::{Answer, Request, fields, index};
use crate::Error;
use crate::discovery::cycle::{Cycle, Limits, Minimums};
use crate::discovery::scoring::Scorer;
use crate::discovery::search::Search;
use crate::js_text::to_fixed;

/// The most neurons to remove that a cycle hears of (Issue #3774). Few of them get
/// a turn, and each becomes a creature first.
const MOST_REMOVALS: usize = 128;

/// Searches for improvements like `discovery.discover`, and with the same
/// fields. Then it scores what was found, keeps what helped and remembers all of
/// it. `cycle` says how, and `discovery.look` works here too.
///
/// The answer has what the search found under `discovery`, next to what became
/// of it.
pub(super) fn run(request: &Request) -> Answer {
    let from = Instant::now();
    let control = control(request.text("run")?);
    control.report(usage(request)?);
    let search = search(request)?;
    let rules = Request(request.object("cycle")?);
    let mut cycle = cycle(&search, &rules)?;
    // Before the search, so that nobody waits hours to hear of a mistake.
    let scorer = scorer(&search.cost_name, &search.data, &rules)?;

    let say = |text: String| {
        if rules.truthy("verbose") {
            control.say(format!("[DiscoveryRunner] {text}"));
        }
    };
    say(format!("Starting discovery for creature {}.", search.id));
    let mut found = search.run(&control)?;
    let removals = &mut found.removals;
    if removals.len() > MOST_REMOVALS {
        removals.sort_by(|a, b| a.impact.total_cmp(&b.impact));
        removals.truncate(MOST_REMOVALS);
    }
    say(took("Discovery phase", from));

    let mut discovery = vec![("ID", JsonValue::String(search.id.clone()))];
    discovery.append(&mut tell(found));
    cycle.discovery = fields(discovery);
    let outcome = cycle.run(&scorer, &control)?;
    say(took("Total discoveryDir run", from));

    let mut discovery = cycle.discovery;
    let scoring_time = JsonValue::Number(outcome.scoring_time);
    discovery.insert("reScoringTime", scoring_time);
    Ok(vec![
        ("discovery", JsonValue::Object(discovery)),
        ("outcome", JsonValue::Object(outcome.answer(&search.id))),
    ])
}

fn took(what: &str, from: Instant) -> String {
    let time = to_fixed(from.elapsed().as_secs_f64() * 1000.0, 1);
    format!("{what} completed in {time} ms.")
}

fn cycle(search: &Search, rules: &Request) -> Result<Cycle, Error> {
    let minimums = Request(rules.object("minimums")?);
    let folder = |name| match rules.optional(name) {
        Some(_) => rules.path(name).map(|folder| Some(folder.to_path_buf())),
        None => Ok(None),
    };
    Ok(Cycle {
        creature: Arc::clone(&search.creature),
        discovery: JsonObject::default(),
        threads: rules.count("threads")?,
        cost_of_growth: search.cost_of_growth,
        minimums: Minimums {
            add_neurons: minimums.count("addNeurons")?,
            add_synapses: minimums.count("addSynapses")?,
            change_squash: minimums.count("changeSquash")?,
            removals: minimums.count("removeLowImpact")?,
        },
        success_cache: folder("successCache")?,
        failure_cache: folder("failureCache")?,
        retry_failures: rules.truthy("retryFailures"),
        cache_limits: limits(rules)?,
        index_size: rules.count("indexSize")?,
        index: index::of(rules)?,
        archive: rules.path("archive")?.to_path_buf(),
        summarise: rules.truthy("summarise"),
        colours: rules.truthy("colours"),
        trace_failures: rules.truthy("trace"),
        verbose: rules.truthy("verbose"),
        seed: rules.seed(),
    })
}

/// How much the caches may hold, when the request says.
fn limits(rules: &Request) -> Result<Option<Limits>, Error> {
    if rules.optional("cacheLimits").is_none() {
        return Ok(None);
    }
    let limits = Request(rules.object("cacheLimits")?);
    Ok(Some(Limits {
        successes: limits.count("successes")?,
        failures: limits.count("failures")?,
        ttl: limits.milliseconds("ttlMs")?,
        archive_ttl: limits.milliseconds("archiveTtlMs")?,
    }))
}

/// What measures creatures with the cost function `name` on the training data in
/// `data`.
pub(super) fn scorer(name: &str, data: &Path, rules: &Request) -> Result<Scorer, Error> {
    let cost = cost(name)?;
    let files = find_bin_files(data);
    let files = files.map_err(|cause| Error::file(data, "read the folder", cause))?;
    if files.is_empty() {
        let folder = data.display();
        return Err(Error::Analysis(format!(
            "there are no .bin files with training data in {folder}"
        )));
    }
    Ok(Scorer {
        files,
        cost,
        output_weights: output_weights(rules)?,
        feedback_loop: rules.truthy("feedbackLoop"),
    })
}

/// The cost function `name`.
pub(super) fn cost(name: &str) -> Result<CostKind, Error> {
    CostKind::from_name(name).ok_or_else(|| {
        let known: Vec<_> = CostKind::ALL.iter().map(|kind| kind.as_str()).collect();
        let known = known.join(", ");
        Error::invalid(format!(
            "there is no cost named '{name}'. There are {known}"
        ))
    })
}

/// How much each output counts, if the request says.
pub(super) fn output_weights(request: &Request) -> Result<Option<Vec<f32>>, Error> {
    request.optional_field("outputWeights", "a list of numbers", |weights| {
        let weights = weights.as_array()?.iter();
        let weights = weights.map(|weight| weight.as_number().map(|weight| weight as f32));
        weights.collect()
    })
}
