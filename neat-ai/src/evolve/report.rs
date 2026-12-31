//! What a run says about a generation.

use std::collections::BTreeMap;

use neat_core::{SquashType, parse_squash_name, squash_name};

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
            let known = parse_squash_name(squash);
            let name = match known {
                // The engine calls it RELU, and creatures have it as ReLU.
                Ok(SquashType::Relu) => "ReLU",
                Ok(known) => squash_name(known),
                Err(_) => squash,
            };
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

#[cfg(test)]
mod tests {
    use neat_core::Creature;
    use neat_core::mutate::MutationOperator;

    use super::*;
    use crate::evolve::member::tests::small;
    use crate::mutation::{Attribution, Chance, Moves};

    fn member(hidden: &[&str]) -> Member {
        let mut neurons = String::new();
        let mut synapses = String::new();
        for (place, squash) in hidden.iter().enumerate() {
            neurons +=
                &format!(r#"{{"type":"hidden","uuid":"h{place}","bias":0,"squash":"{squash}"}},"#);
            synapses += &format!(
                r#"{{"fromUUID":"input-0","toUUID":"h{place}","weight":1}},
                {{"fromUUID":"h{place}","toUUID":"output-0","weight":1}},"#
            );
        }
        let creature = Creature::from_json(&format!(
            r#"{{"input":2,"output":1,"forwardOnly":true,"neurons":[{neurons}
            {{"type":"output","uuid":"output-0","bias":0,"squash":"IDENTITY"}}],
            "synapses":[{synapses}
            {{"fromUUID":"input-1","toUUID":"output-0","weight":1}}]}}"#
        ));
        Member::new(creature.unwrap())
    }

    #[test]
    fn squashes_are_counted_by_their_present_names() {
        assert_eq!(squashes(&[]), BTreeMap::new());
        let members = [member(&["RELU", "TANH"]), member(&["ReLU"])];
        let counts = squashes(&members);
        let counts: Vec<_> = counts
            .iter()
            .map(|(name, &count)| (&name[..], count))
            .collect();
        assert_eq!(counts, [("IDENTITY", 2), ("ReLU", 2), ("TANH", 1)]);
    }

    #[test]
    fn the_mean_size_counts_the_inputs_too() {
        assert_eq!(sizes(&[]), (0.0, 0.0));
        assert_eq!(sizes(&[Member::new(small(1.0))]), (2.0, 1.0));
        // 2 inputs, 1 output and as many hidden neurons, each with 2 connections.
        assert_eq!(
            sizes(&[member(&["TANH"]), member(&["TANH"; 3])]),
            (5.0, 5.0)
        );
    }

    fn report(own: Outcome) -> Report {
        Report {
            operators: vec![(MutationOperator::AddNeuron, own)],
            mcmc: Chance {
                proposed: 4,
                accepted: 1,
                rejected: 3,
            },
            attribution: Attribution {
                resolved_offspring: 2,
                multi_operator_offspring: 1,
                evaluation_ms: 12.0,
                ..Attribution::default()
            },
        }
    }

    #[test]
    fn operators_that_did_nothing_have_no_line() {
        assert_eq!(operators(&Report::default()), None);
        assert_eq!(operators(&report(Outcome::default())), None);
    }

    #[test]
    fn an_operator_has_its_counts_on_one_line() {
        let places = |input_adjacent, mid| Places {
            input_adjacent,
            mid,
            ..Places::default()
        };
        let mut own = Outcome::default();
        own.proposed = 5;
        own.no_change = 1;
        own.applied = 4;
        own.reverted = 1;
        own.evaluated = 3;
        own.accepted = 1;
        own.rejected = 2;
        own.evaluation_ms = 120.4;
        own.score_delta = Some(Moves {
            count: 3,
            min: -0.5,
            median: 0.25,
            max: 1.0,
        });
        own.depth_buckets = places(4, 0);
        own.accepted_depth_buckets = places(1, 0);
        own.rejected_depth_buckets = places(0, 2);
        own.sole_attributed = 2;
        own.co_attributed = 1;

        let start = "[MutationOps] ADD_NODE proposed=5 noChange=1 applied=4 reverted=1 \
             evaluated=3 accepted=1 rejected=2 evalMs=120";
        let end = " || resolved=2 multiOperator=1 discarded=0 evalMs=12 mcmc=1/4";
        let middle = " delta[n=3 min=-0.5000 med=0.2500 max=1.0000] \
             depth[in=4 mid=0 out=0 ?=0] depthAccepted[in=1 mid=0 out=0 ?=0] \
             depthRejected[in=0 mid=2 out=0 ?=0] attribution[sole=2 co=1]";
        let line = operators(&report(own.clone())).unwrap();
        assert_eq!(line, format!("{start}{middle}{end}"));

        // Places are named only when there is something in them.
        own.score_delta = None;
        own.accepted_depth_buckets = Places::default();
        own.rejected_depth_buckets = Places::default();
        own.co_attributed = 0;
        let line = operators(&report(own)).unwrap();
        assert_eq!(line, format!("{start} depth[in=4 mid=0 out=0 ?=0]{end}"));
    }

    #[test]
    fn a_number_is_short_and_still_says_how_large_it_is() {
        for (value, text) in [
            (0.0, "0"),
            (f64::NAN, "NaN"),
            (1.25, "1.2500"),
            (-0.000_012_34, "-1.23e-5"),
            (2_500_000.0, "2.50e+6"),
        ] {
            assert_eq!(short(value), text);
        }
    }
}
