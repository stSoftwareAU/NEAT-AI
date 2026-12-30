//! Looking for synapses and neurons that would improve a creature, with
//! NEAT-AI-Discovery's analysis of what was recorded.
//!
//! NEAT-AI-Discovery does the arithmetic, on the GPU. Here are what it is asked,
//! which of its candidates are worth keeping, and what the log is told about
//! neurons that nothing was found for.

mod report;

use std::collections::HashSet;
use std::path::Path;

use neat_ai_discovery::{
    AnalyzeParallelInput, AnalyzeParallelOutput, CandidateNeuronJson, CandidateSynapseJson,
    CoordinatedStructuralCandidateJson, analyze_parallel_typed,
};
use neat_core::Creature;

use super::engine;
use super::log::Log;
use crate::Error;
use report::Diagnostic;

/// How many candidates to ask for, for each neuron that is looked at.
const SYNAPSES_EACH: usize = 10;
const NEURONS_EACH: usize = 5;

/// How many candidates to ask for at the least.
const FEWEST_SYNAPSES: usize = 50;
const FEWEST_NEURONS: usize = 25;

/// What to look at, and for how long.
#[derive(Debug, Clone, Copy)]
pub struct NeuronAnalysis<'a> {
    /// The creature that was recorded.
    pub creature: &'a Creature,
    /// The file with the recording.
    pub recording: &'a Path,
    /// The UUIDs of the neurons to find improvements for.
    pub neurons: &'a [&'a str],
    /// When to stop, in milliseconds since 1970. What was found by then counts.
    pub deadline: Option<f64>,
    /// How much memory the analysis may use, in megabytes. It gets whole ones,
    /// and 0 sets no limit.
    pub memory_budget_mb: Option<f64>,
    /// The name of the cost that the creature is trained on. Of a caller's own
    /// cost nothing is known.
    pub cost_name: &'a str,
    /// The process that runs the analysis, which is lost if the GPU driver
    /// takes it down. Without one the analysis runs in this process.
    pub gpu_lifecycle: Option<u64>,
}

/// What an analysis found.
#[derive(Debug, Default)]
pub struct Findings {
    /// The best synapse to add for each neuron that gains by one, best first.
    pub helpful_synapses: Vec<CandidateSynapseJson>,
    /// The synapse that does the most harm.
    pub harmful_synapse: Option<CandidateSynapseJson>,
    /// Neurons to add, best first.
    pub helpful_neurons: Vec<CandidateNeuronJson>,
    /// Changes that only work together, best first.
    pub coordinated: Vec<CoordinatedStructuralCandidateJson>,
    /// How the search for synapses went, if it has anything to show.
    pub synapses: Option<Pass>,
    /// How the search for neurons went, if it has anything to show.
    pub neurons: Option<Pass>,
    /// Whether the analysis was stopped before it had been through every neuron.
    pub cut_short: bool,
    /// What to tell the log.
    pub log: Log,
}

/// How one half of an analysis went.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Pass {
    /// Whether it ran on the GPU.
    pub gpu_used: Option<bool>,
    /// How many candidates it found, and how many of those it returned.
    pub candidates: Option<(usize, usize)>,
}

impl NeuronAnalysis<'_> {
    /// Runs the analysis.
    pub fn run(&self) -> Result<Findings, Error> {
        self.findings(analyze_parallel_typed(self.request()))
    }

    /// What NEAT-AI-Discovery is asked.
    pub fn request(&self) -> AnalyzeParallelInput {
        let count = self.neurons.len();
        let creature = engine::creature(self.creature);
        let memory_budget_mb = self.memory_budget_mb.map(|megabytes| megabytes as u64);
        AnalyzeParallelInput {
            parquet_file: self.recording.to_string_lossy().into_owned(),
            focus_neurons: self.neurons.iter().map(ToString::to_string).collect(),
            max_synapse_candidates: Some(FEWEST_SYNAPSES.max(count * SYNAPSES_EACH)),
            max_neuron_candidates: Some(FEWEST_NEURONS.max(count * NEURONS_EACH)),
            analysis_deadline_ms: self.deadline.map(|deadline| deadline as u64),
            gpu_lifecycle_id: self.gpu_lifecycle,
            include_synapse_analysis: None,
            include_neuron_analysis: None,
            random_seed: None,
            previous_neuron_fingerprints: None,
            module_outcome_tracker: None,
            temperature: 1.0,
            max_analysis_memory_mb: memory_budget_mb.filter(|&megabytes| megabytes > 0),
            max_discovery_wall_clock_minutes: None,
            failure_cache: None,
            discovery_outcome_log: None,
            cost_name: None,
            task_descriptor: Some(engine::task(self.cost_name, creature.output)),
            creature,
        }
    }

    /// What is worth keeping of NEAT-AI-Discovery's `output`.
    pub fn findings(&self, output: AnalyzeParallelOutput) -> Result<Findings, Error> {
        if !output.success {
            let cause = output.error;
            let cause = cause.unwrap_or_else(|| "analysis did not return a result".to_string());
            return Err(Error::Analysis(cause));
        }
        let mut log = Log::default();
        let cancelled = output.cancelled == Some(true);

        let went = output.synapse_metadata.as_ref();
        let synapses_cut_short = went.is_some_and(|went| {
            let left = went.completed_focus_neurons < went.total_focus_neurons;
            went.starved || went.timed_out && left
        });
        let helpful = output.helpful_synapses.unwrap_or_default();
        let harmful = output.harmful_synapses.unwrap_or_default();
        let diagnostics = output.synapse_diagnostics.unwrap_or_default();
        let nothing = helpful.is_empty() && harmful.is_empty() && diagnostics.is_empty();
        let synapses = (!nothing).then_some(Pass {
            gpu_used: output.synapse_gpu_used,
            candidates: went.map(|went| (went.candidates_found, went.candidates_returned)),
        });
        let gain = |synapse: &CandidateSynapseJson| synapse.expected_creature_score_gain;
        let harmful_synapse = harmful
            .into_iter()
            .filter(|synapse| gain(synapse).is_finite() && gain(synapse) < 0.0)
            .min_by(|one, other| gain(one).total_cmp(&gain(other)));
        let mut helpful_synapses = improvements(helpful, gain);
        let mut targets = HashSet::new();
        helpful_synapses.retain(|synapse| targets.insert(synapse.to_neuron_uuid.clone()));
        if synapses.is_some() && helpful_synapses.is_empty() {
            let diagnostics: Vec<_> = diagnostics.iter().map(Diagnostic::from).collect();
            report::nothing_found(&mut log, "synapse", self.neurons, &diagnostics);
        }

        let went = output.neuron_metadata.as_ref();
        let neurons_cut_short = went.is_some_and(|went| {
            let left = went.completed_focus_neurons < went.total_focus_neurons;
            went.starved || went.timed_out && left
        });
        let helpful = output.helpful_neurons.unwrap_or_default();
        let mut coordinated = output.coordinated_structural_candidates.unwrap_or_default();
        let diagnostics = output.neuron_diagnostics.unwrap_or_default();
        let nothing = helpful.is_empty() && coordinated.is_empty() && diagnostics.is_empty();
        let neurons = (!nothing).then_some(Pass {
            gpu_used: output.neuron_gpu_used,
            candidates: went.map(|went| (went.candidates_found, went.candidates_returned)),
        });
        let helpful_neurons = improvements(helpful, |neuron| neuron.expected_creature_score_gain);
        best_first(&mut coordinated, |together| {
            let gain = together.expected_creature_score_gain;
            if gain.is_finite() { gain } else { 0.0 }
        });
        if neurons.is_some() && helpful_neurons.is_empty() {
            let diagnostics: Vec<_> = diagnostics.iter().map(Diagnostic::from).collect();
            report::nothing_found(&mut log, "neuron", self.neurons, &diagnostics);
        }

        Ok(Findings {
            helpful_synapses,
            harmful_synapse,
            helpful_neurons,
            coordinated,
            synapses,
            neurons,
            cut_short: cancelled || synapses_cut_short || neurons_cut_short,
            log,
        })
    }
}

/// Those of `candidates` that promise a gain, best first.
fn improvements<T>(mut candidates: Vec<T>, gain: impl Fn(&T) -> f32) -> Vec<T> {
    candidates.retain(|candidate| gain(candidate).is_finite() && gain(candidate) > 0.0);
    best_first(&mut candidates, gain);
    candidates
}

fn best_first<T>(candidates: &mut [T], gain: impl Fn(&T) -> f32) {
    candidates.sort_by(|one, other| gain(other).total_cmp(&gain(one)));
}
