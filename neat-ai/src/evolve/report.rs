//! What a run says about a generation.

use std::collections::BTreeMap;

use neat_core::{parse_squash_name, squash_name};

use super::member::Member;
use super::statistics::{Phases, ScorerTotals, Throughput};
use crate::js_text::{number, to_exponential, to_fixed};
use crate::mutation::{Outcome, Places, Report, name};

/// How often the creatures have each squash. Inputs have none.
pub(super) fn squashes(members: &[Member]) -> BTreeMap<String, usize> {
    let mut counts = BTreeMap::new();
    let neurons = members
        .iter()
        .flat_map(|member| &member.creature().structure().neurons);
    for neuron in neurons.filter(|neuron| neuron.neuron_type != "constant") {
        if let Some(squash) = &neuron.squash {
            let name =
                parse_squash_name(squash).map_or(squash.as_str(), |known| squash_name(known));
            *counts.entry(name.to_owned()).or_default() += 1;
        }
    }
    counts
}

/// The mean number of neurons, inputs included, and that of connections.
pub(super) fn sizes(members: &[Member]) -> (f64, f64) {
    if members.is_empty() {
        return (0.0, 0.0);
    }
    let structures = members.iter().map(|member| member.creature().structure());
    let (neurons, synapses) = structures.fold((0, 0), |(neurons, synapses), creature| {
        let of_this = creature.input + creature.neurons.len();
        (neurons + of_this, synapses + creature.synapses.len())
    });
    let count = members.len() as f64;
    (neurons as f64 / count, synapses as f64 / count)
}

fn rounded(ms: f64) -> String {
    number(ms.round())
}

/// How long each part took.
pub(super) fn timing(phases: &Phases, tuning_ms: f64) -> String {
    let overlap = phases.result_processing_ms + phases.speciation_ms;
    let parts = [
        ("fitness", phases.fitness_ms),
        ("breeding", phases.breeding_ms),
        ("breedingWorker", phases.breeding_worker_ms),
        ("mainThreadOverlap", phases.main_thread_overlap_ms),
        ("resultProcessing", phases.result_processing_ms),
        ("pipelineOverlap", overlap),
        ("sort", phases.sort_ms),
        ("writeScores", phases.write_scores_ms),
        ("fineTune", tuning_ms),
        ("mutation", phases.mutation_ms),
        ("deduplication", phases.deduplication_ms),
        ("speciation", phases.speciation_ms),
        ("total", phases.total_ms),
    ];
    let parts = parts
        .iter()
        .filter(|(name, ms)| *name != "pipelineOverlap" || *ms > 0.0)
        .map(|(name, ms)| format!(" {name}={}ms", rounded(*ms)));
    format!("[Timing]{}", parts.collect::<String>())
}

/// How much was done in that time.
pub(super) fn throughput(own: &Throughput, scorer: &ScorerTotals) -> String {
    format!(
        "[Throughput] wall={}ms nonFitness={}ms gensPerHour={} \
         fast=busy{}ms/idle{}ms/depth{}/wait{}ms heavy=busy{}ms/idle{}ms/depth{}/wait{}ms \
         scorer={}ms/scored{}/batchScored{}/perCreatureScored{}/batchInvocations{}\
         /creaturesPerSec{} corruptParentSkips={}",
        rounded(own.wall_clock_ms),
        rounded(own.non_fitness_ms),
        to_fixed(own.generations_per_hour, 1),
        rounded(own.fast_busy_ms),
        rounded(own.fast_idle_ms),
        own.fast_queue_max_depth,
        rounded(own.fast_wait_ms),
        rounded(own.heavy_busy_ms),
        rounded(own.heavy_idle_ms),
        own.heavy_queue_max_depth,
        rounded(own.heavy_wait_ms),
        to_fixed(own.scorer_ms, 1),
        own.scored_creature_count,
        scorer.creatures_batch_scored,
        scorer.creatures_per_creature_scored,
        scorer.batch_scorer_invocations,
        to_fixed(own.creatures_per_sec, 1),
        own.corrupt_parent_skips,
    )
}

/// A number short enough to read among others.
fn short(value: f64) -> String {
    let size = value.abs();
    if !value.is_finite() || value == 0.0 {
        number(value)
    } else if (0.001..1e6).contains(&size) {
        to_fixed(value, 4)
    } else {
        to_exponential(value, 2)
    }
}

fn places(own: &Places) -> String {
    let Places {
        input_adjacent,
        mid,
        output_adjacent,
        unknown,
    } = own;
    format!("[in={input_adjacent} mid={mid} out={output_adjacent} ?={unknown}]")
}

fn outcome(operator: &str, own: &Outcome) -> String {
    let mut text = format!(
        "{operator} proposed={} noChange={} applied={} reverted={} evaluated={} accepted={} \
         rejected={} evalMs={}",
        own.proposed,
        own.no_change,
        own.applied,
        own.reverted,
        own.evaluated,
        own.accepted,
        own.rejected,
        rounded(own.evaluation_ms),
    );
    if let Some(moves) = &own.score_delta {
        let [min, med, max] = [moves.min, moves.median, moves.max].map(short);
        text += &format!(" delta[n={} min={min} med={med} max={max}]", moves.count);
    }
    if own.applied > 0 {
        text += &format!(" depth{}", places(&own.depth_buckets));
    }
    for (name, own) in [
        ("depthAccepted", &own.accepted_depth_buckets),
        ("depthRejected", &own.rejected_depth_buckets),
    ] {
        if *own != Places::default() {
            text += &format!(" {name}{}", places(own));
        }
    }
    if own.co_attributed > 0 {
        let (sole, co) = (own.sole_attributed, own.co_attributed);
        text += &format!(" attribution[sole={sole} co={co}]");
    }
    text
}

/// What the operators did, when they did anything.
pub(super) fn operators(report: &Report) -> Option<String> {
    let busy = report
        .operators
        .iter()
        .filter(|(_, own)| own.proposed > 0 || own.evaluated > 0);
    let parts: Vec<_> = busy
        .map(|(operator, own)| outcome(name(*operator), own))
        .collect();
    if parts.is_empty() {
        return None;
    }
    let (all, chance) = (&report.attribution, &report.mcmc);
    Some(format!(
        "[MutationOps] {} || resolved={} multiOperator={} discarded={} evalMs={} mcmc={}/{}",
        parts.join(" | "),
        all.resolved_offspring,
        all.multi_operator_offspring,
        all.discarded_offspring,
        rounded(all.evaluation_ms),
        chance.accepted,
        chance.proposed,
    ))
}
