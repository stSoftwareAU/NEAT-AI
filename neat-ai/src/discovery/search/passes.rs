//! Going through a recording again and again, each time for other neurons, until
//! the time is up or every neuron had its turn.

use std::collections::HashSet;
use std::fmt::Display;

use neat_ai_discovery::{
    CandidateNeuronJson, CandidateSynapseJson, CoordinatedStructuralCandidateJson,
    RemovalCandidateJson,
};
use neat_core::JsonValue;

use super::budget::{Footprint, WARM_UP, WARM_UP_FACTOR, WarmUp, patience};
use super::duration::short;
use super::voice::Voice;
use super::waiting::Timed;
use super::{Outcome, Reached};
use crate::Error;
use crate::discovery::log::Level::Warn;
use crate::discovery::squash_analysis::{BetterSquash, HarmfulNeuron};
use crate::discovery::{analysis, squash_analysis};
use crate::js_text::{compact, to_fixed};

/// How many passes to make at the most.
const PASSES: usize = 11;

/// A pass that puts more than this part of all weight on its first neurons will
/// find little new.
const HIGH_CONCENTRATION: f64 = 0.5;

/// The neurons for a pass.
#[derive(Debug, Default)]
pub(super) struct Chosen {
    /// Their UUIDs.
    pub(super) neurons: Vec<String>,
    /// Which part of all weight is on them, if they were weighed.
    pub(super) concentration: Option<f64>,
}

/// What a pass is made of. Times are in milliseconds since 1970, and a
/// `patience` is how long to wait before a step is left behind.
pub(super) trait Steps {
    fn now(&self) -> f64;
    fn memory_is_short(&mut self) -> bool;
    /// How much memory is in use, for the log.
    fn memory(&self) -> String;
    /// Chooses `count` neurons that are not among the `tried` ones. `retry` is the
    /// number of the pass, after the first.
    fn choose(
        &mut self,
        tried: &HashSet<String>,
        count: usize,
        retry: Option<usize>,
        patience: f64,
    ) -> Result<Timed<Chosen>, Error>;
    /// Looks for synapses and neurons to add. `None` when the analysis failed,
    /// and the log has why.
    fn analyse(
        &mut self,
        neurons: &[String],
        deadline: Option<f64>,
        patience: f64,
    ) -> Result<Timed<Option<analysis::Findings>>, Error>;
    /// Looks for better activation functions.
    fn analyse_squashes(
        &mut self,
        neurons: &[String],
        deadline: f64,
        patience: f64,
    ) -> Result<Timed<squash_analysis::Findings>, Error>;
    /// The neurons that hardly matter, of those that were seen while choosing.
    fn removals(&mut self) -> Vec<RemovalCandidateJson>;
}

/// The rules for the passes.
#[derive(Debug, Clone, Copy)]
pub(super) struct Passes<'a> {
    pub(super) voice: Voice<'a>,
    pub(super) footprint: Footprint,
    /// Whether memory was short at the start, and the footprint is the smallest.
    /// The first chunk then runs whatever memory there is.
    pub(super) degraded: bool,
    /// How long a chunk should take at the most, on average. 0 is no limit.
    pub(super) chunk_budget: f64,
    /// When to stop.
    pub(super) deadline: f64,
    /// How long a step may go on after its deadline.
    pub(super) grace: f64,
}

/// What a search found.
#[derive(Debug, Default)]
pub struct Found {
    /// How the search ended.
    pub outcome: Outcome,
    /// How far the recording got, if that was not enough to analyse.
    pub reached: Option<Reached>,
    /// Synapses to add.
    pub synapses: Vec<CandidateSynapseJson>,
    /// Neurons to add.
    pub neurons: Vec<CandidateNeuronJson>,
    /// Changes that only help together.
    pub coordinated: Vec<CoordinatedStructuralCandidateJson>,
    /// A synapse that does harm.
    pub harmful_synapse: Option<CandidateSynapseJson>,
    /// Neurons that do harm.
    pub harmful_neurons: Vec<HarmfulNeuron>,
    /// Better activation functions.
    pub squashes: Vec<BetterSquash>,
    /// Neurons that hardly matter.
    pub removals: Vec<RemovalCandidateJson>,
    /// What it took.
    pub effort: Effort,
}

/// What it took to find something. Times are in milliseconds.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Effort {
    /// How many neurons had a turn.
    pub neurons: usize,
    /// How many passes there were after the first.
    pub retries: usize,
    /// The time from the first pass to the last.
    pub total: f64,
    /// The time spent on choosing neurons.
    pub choosing: f64,
    /// The time spent on looking for synapses and neurons.
    pub analysis: f64,
    /// The time spent on looking for activation functions.
    pub squashes: f64,
}

/// Why there are no more passes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum End {
    /// There is nothing left to look at, or no time to.
    Done,
    NoneAllowed,
    MemoryShort,
    Stalled,
}

impl Passes<'_> {
    pub(super) fn run<S: Steps>(&self, steps: &mut S) -> Result<Found, Error> {
        let started = steps.now();
        let mut run = Run {
            rules: self,
            steps,
            found: Found::default(),
            tried: HashSet::new(),
            all: Chunks::default(),
            first_pass: Chunks::default(),
            first_pass_cut: false,
        };
        let mut end = End::Done;
        for pass in 0..PASSES {
            if let Some(why) = run.pass(pass)? {
                end = why;
                break;
            }
            run.found.effort.retries = pass;
        }
        let outcome = run.outcome(end);
        let mut found = run.found;
        found.outcome = outcome;
        found.effort.total = steps.now() - started;
        found.removals = steps.removals();
        let count = found.removals.len();
        if count > 0 {
            self.info(format!(
                "found {count} low-impact removal candidate{}",
                plural(count)
            ));
        }
        Ok(found)
    }

    fn info(&self, text: impl Display) {
        self.voice.progress(text);
    }

    fn warn(&self, text: impl Display) {
        let Voice { journal, id, .. } = self.voice;
        journal.say(Warn, format!("[Neat] Discovery {id} {text}"));
    }

    fn candidate(&self, scope: &str, candidate: &Candidate) {
        let Candidate {
            from,
            to,
            gain,
            improved,
            total,
            comment,
        } = candidate;
        let tag = tag(comment.as_deref());
        let gain = gain * 100.0;
        let sign = if gain >= 0.0 { "+" } else { "" };
        let gain = to_fixed(gain, 4);
        let comment = comment.as_ref().map_or_else(String::new, |comment| {
            format!(" comment={}", compact(&JsonValue::String(comment.clone())))
        });
        self.info(format_args!(
            "{scope} {tag} {from} -> {to} expected={sign}{gain}% improved={improved}/{total}{comment}"
        ));
    }
}

/// How many chunks went to the analysis, and how many came back.
#[derive(Default)]
struct Chunks {
    sent: usize,
    answered: usize,
}

struct Run<'a, S> {
    rules: &'a Passes<'a>,
    steps: &'a mut S,
    found: Found,
    tried: HashSet<String>,
    all: Chunks,
    first_pass: Chunks,
    /// Whether the deadline kept the first pass from ending.
    first_pass_cut: bool,
}

impl<S: Steps> Run<'_, S> {
    fn outcome(&self, end: End) -> Outcome {
        match end {
            End::MemoryShort => Outcome::HeapAborted,
            End::Stalled => Outcome::Stalled,
            End::Done | End::NoneAllowed if self.first_pass_cut => Outcome::AnalysisTimeout,
            End::NoneAllowed => Outcome::SkippedMaxNeurons,
            End::Done if self.all.sent > 0 && self.all.answered == 0 => {
                Outcome::NativeAnalysisUnavailable
            }
            End::Done if self.first_pass.answered < self.first_pass.sent => {
                Outcome::NativeAnalysisPartial
            }
            End::Done => Outcome::Completed,
        }
    }

    /// Makes one pass. Says why it is the last, if it is.
    fn pass(&mut self, pass: usize) -> Result<Option<End>, Error> {
        let rules = self.rules;
        if self.steps.memory_is_short() {
            let memory = self.steps.memory();
            if !rules.degraded || pass > 0 {
                let tried = self.tried.len();
                rules.warn(format_args!(
                    "analysis aborted: heap CRITICAL during analysis loop after {tried} neuron(s) [{memory}]"
                ));
                return Ok(Some(End::MemoryShort));
            }
            rules.warn(format_args!(
                "heap CRITICAL at degraded analysis start — running one minimal-footprint pass to completion [{memory}] (#3296)"
            ));
        }
        if rules.footprint.neurons == 0 {
            rules.info("skipping analysis phase because discoveryMaxNeurons <= 0");
            return Ok(Some(End::NoneAllowed));
        }
        let Some(neurons) = self.choose(pass)? else {
            return Ok(Some(End::Done));
        };

        let end = self.analyse(pass, &neurons)?;
        let found = &self.found;
        let anything = !found.synapses.is_empty()
            || !found.neurons.is_empty()
            || !found.coordinated.is_empty()
            || found.harmful_synapse.is_some()
            || !found.harmful_neurons.is_empty()
            || !found.squashes.is_empty();
        if anything {
            rules.info("accumulated candidate updates; continuing search while time remains.");
        }
        let tried = self.tried.len();
        if end == Some(End::Stalled) {
            let memory = self.steps.memory();
            rules.info(format_args!(
                "analysis throughput stalled after evaluating {tried} neuron(s); aborting retry loop [{memory}]"
            ));
        }
        if end.is_some() {
            return Ok(end);
        }
        let left = rules.deadline - self.steps.now();
        if left <= 0.0 {
            rules.info(format_args!(
                "analysis timeout reached after evaluating {tried} neuron(s)"
            ));
            return Ok(Some(End::Done));
        }
        rules.info(format_args!(
            "retrying with different neurons ({} remaining, retry {})",
            short(left),
            pass + 1
        ));
        Ok(None)
    }

    /// Chooses neurons that had no turn yet. `None` when there are none.
    fn choose(&mut self, pass: usize) -> Result<Option<Vec<String>>, Error> {
        let rules = self.rules;
        let started = self.steps.now();
        let patience = patience(started, rules.deadline, rules.grace, None);
        let retry = (pass > 0).then_some(pass);
        let chosen = self
            .steps
            .choose(&self.tried, rules.footprint.neurons, retry, patience)?;
        let took = self.steps.now() - started;
        self.found.effort.choosing += took;
        let Timed::Done(chosen) = chosen else {
            rules.warn(format_args!(
                "focus selection still running {} after it started, past the analysis deadline + grace {}; abandoning it and answering with the candidates found so far (Issue #4280)",
                short(patience),
                short(rules.grace)
            ));
            self.first_pass_cut |= pass == 0;
            return Ok(None);
        };

        let before = self.tried.len();
        let mut neurons = chosen.neurons;
        neurons.retain(|uuid| self.tried.insert(uuid.clone()));
        let retry = retry.map_or_else(String::new, |retry| {
            format!(" (retry {retry}, {before} already tried)")
        });
        let count = neurons.len();
        rules.info(format_args!(
            "selected {count} focus neuron{} in {}{retry}",
            plural(count),
            short(took)
        ));
        if let Some(concentration) = chosen.concentration {
            let high = concentration >= HIGH_CONCENTRATION;
            rules.info(format_args!(
                "focus weight concentration ratio {}{}",
                to_fixed(concentration, 4),
                if high {
                    " ⚠️ high (plateau risk)"
                } else {
                    ""
                }
            ));
        }
        self.found.effort.neurons += count;
        if count == 0 {
            rules.info("no new neurons to analyze, stopping retry loop");
            return Ok(None);
        }
        Ok(Some(neurons))
    }

    /// Analyses `neurons`, some at a time. Says why the search has to end, if it
    /// has to.
    fn analyse(&mut self, pass: usize, neurons: &[String]) -> Result<Option<End>, Error> {
        let rules = self.rules;
        let size = match rules.footprint.chunk {
            0 => neurons.len(),
            size => size,
        };
        let count = neurons.len().div_ceil(size);
        let limited = rules.chunk_budget > 0.0;
        // What the chunks after the warm-up took, and may take.
        let mut warm_from = 0.0;
        let mut budget = f64::INFINITY;
        let mut analysing = 0.0;
        for (at, chunk) in neurons.chunks(size).enumerate() {
            let number = at + 1;
            let name = format!("{number}/{count}");
            let spared = rules.degraded && pass == 0 && at == 0;
            if self.steps.memory_is_short() && !spared {
                let memory = self.steps.memory();
                rules.warn(format_args!(
                    "analysis aborted: heap CRITICAL during analysis loop before chunk {name} [{memory}]"
                ));
                return Ok(Some(End::MemoryShort));
            }
            let so_far = self.steps.now() - warm_from;
            if limited && at >= WARM_UP && so_far >= budget {
                rules.info(format_args!(
                    "aborting remaining chunks before chunk {name}: iteration wall-clock {} exceeds cap {} (perChunkMaxMs * chunks)",
                    short(so_far),
                    short(budget)
                ));
                return Ok(Some(End::Stalled));
            }
            let Some(took) = self.analyse_chunk(pass, &name, chunk)? else {
                return Ok(Some(End::Stalled));
            };
            analysing += took;
            if number == WARM_UP {
                warm_from = self.steps.now();
                budget = rules.chunk_budget * count.saturating_sub(number).max(1) as f64;
            }
            if limited && took >= rules.chunk_budget {
                let to_come = count - number;
                let average = analysing / number as f64;
                if !self.may_go_on(&name, number, to_come, took, average) {
                    return Ok(Some(End::Stalled));
                }
            }
            if rules.deadline - self.steps.now() <= 0.0 {
                self.first_pass_cut |= pass == 0 && number < count;
                break;
            }
        }
        Ok(None)
    }

    /// Whether to go on after a chunk that took more than its budget. It is the
    /// chunk with this `number`, and there are `to_come` more.
    fn may_go_on(
        &self,
        name: &str,
        number: usize,
        to_come: usize,
        took: f64,
        average: f64,
    ) -> bool {
        let rules = self.rules;
        let budget = rules.chunk_budget;
        let exceeded = format!(
            "rust combined analysis chunk {name} exceeded per-chunk budget {} (elapsed {}",
            short(budget),
            short(took)
        );
        if number < WARM_UP {
            let left = (rules.deadline - self.steps.now()).max(0.0);
            let warm_up = WarmUp::new(took, budget, to_come, left);
            let verdict = match warm_up.stop {
                Some(why) => format!("aborting ({why})"),
                None => "continuing".to_string(),
            };
            rules.info(format_args!(
                "{exceeded}); within warm-up window ({number}/{WARM_UP} chunks completed), remaining={}, allowance={} ({WARM_UP_FACTOR}×), need_for_rest={} → {verdict}",
                short(left),
                short(warm_up.allowance),
                short(warm_up.for_the_rest),
            ));
            return warm_up.stop.is_none();
        }
        let average_text = short(average);
        if average >= budget {
            rules.info(format_args!(
                "{exceeded}, avg {average_text} over {number} chunks); aborting remaining chunks"
            ));
            return false;
        }
        rules.info(format_args!(
            "{exceeded}) but average {average_text} over {number} chunks remains within budget; continuing"
        ));
        true
    }

    /// Analyses `neurons`. Says how long the search for synapses and neurons
    /// took, or `None` when a step was left behind.
    fn analyse_chunk(
        &mut self,
        pass: usize,
        name: &str,
        neurons: &[String],
    ) -> Result<Option<f64>, Error> {
        let rules = self.rules;
        let Passes {
            grace, deadline, ..
        } = *rules;
        let budget = (rules.chunk_budget > 0.0).then_some(rules.chunk_budget);
        let started = self.steps.now();
        let chunk_deadline = budget.map(|budget| started + budget + grace);
        let wait = patience(started, deadline, grace, None);
        let findings = self.steps.analyse(neurons, chunk_deadline, wait)?;
        let took = self.steps.now() - started;
        self.found.effort.analysis += took;
        let Timed::Done(findings) = findings else {
            rules.warn(format_args!(
                "native combined analysis still running {} after it started on chunk {name}, past the analysis deadline + grace {}; abandoning it and answering with the candidates found so far (Issue #4280)",
                short(wait),
                short(grace)
            ));
            return Ok(None);
        };
        self.all.count(findings.is_some());
        if pass == 0 {
            self.first_pass.count(findings.is_some());
            self.first_pass_cut |= findings.as_ref().is_some_and(|found| found.cut_short);
        }
        rules.report(name, neurons.len(), took, findings.as_ref());

        let started = self.steps.now();
        // Once the analysis answered, the squashes may take what time is left.
        let answered = findings.is_some();
        let unanswered_only = |limit: Option<f64>| limit.filter(|_| !answered);
        let squash_deadline =
            unanswered_only(chunk_deadline).map_or(deadline, |limit| limit.min(deadline));
        let wait = patience(started, deadline, grace, unanswered_only(budget));
        let squashes = self
            .steps
            .analyse_squashes(neurons, squash_deadline, wait)?;
        let squashes = match squashes {
            Timed::Done(squashes) => {
                if squashes.cut_short {
                    self.first_pass_cut |= answered && pass == 0;
                    rules.info(format_args!(
                        "squash analysis on chunk {name} stopped at the analysis deadline before every neuron was analysed (Issue #4280)"
                    ));
                }
                Some(squashes)
            }
            Timed::LeftBehind => {
                rules.warn(format_args!(
                    "squash analysis still running {} after it started on chunk {name}, past its budget + grace {}; abandoning it and answering with the candidates found so far (Issue #4280)",
                    short(wait),
                    short(grace)
                ));
                None
            }
        };
        let squashes_took = self.steps.now() - started;
        self.found.effort.squashes += squashes_took;
        let ended = squashes.is_some();
        let squashes = squashes.unwrap_or_default();
        rules.report_squashes(squashes_took, &squashes);

        let found = &mut self.found;
        if let Some(findings) = findings {
            found.synapses.extend(findings.helpful_synapses);
            found.neurons.extend(findings.helpful_neurons);
            found.coordinated.extend(findings.coordinated);
            if found.harmful_synapse.is_none() {
                found.harmful_synapse = findings.harmful_synapse;
            }
        }
        found.squashes.extend(squashes.better);
        found.harmful_neurons.extend(squashes.harmful);
        Ok(ended.then_some(took))
    }
}

impl Chunks {
    fn count(&mut self, answered: bool) {
        self.sent += 1;
        self.answered += usize::from(answered);
    }
}

impl Passes<'_> {
    fn report(&self, name: &str, count: usize, took: f64, found: Option<&analysis::Findings>) {
        let gpu = |pass: Option<analysis::Pass>, what| {
            let used = pass?.gpu_used?;
            Some(format!("{what}={}", if used { "gpu" } else { "cpu" }))
        };
        let gpu = found.map_or_else(Vec::new, |found| {
            let gpu = [gpu(found.synapses, "synapse"), gpu(found.neurons, "neuron")];
            gpu.into_iter().flatten().collect()
        });
        let gpu = match gpu.as_slice() {
            [] => String::new(),
            gpu => format!(" [{}]", gpu.join(" ")),
        };
        self.info(format_args!(
            "rust combined analysis chunk {name} ({count} neuron{}) in {}{gpu}",
            plural(count),
            short(took)
        ));
        let Some(found) = found.filter(|_| self.voice.verbose) else {
            return;
        };

        let synapses: Vec<_> = found.helpful_synapses.iter().map(Candidate::from).collect();
        let neurons: Vec<_> = found.helpful_neurons.iter().map(Candidate::from).collect();
        let fallbacks = |candidates: &[Candidate]| {
            let candidates = candidates.iter();
            let tags = candidates.map(|candidate| tag(candidate.comment.as_deref()));
            tags.filter(|&tag| tag == "FALLBACK").count()
        };
        let mut counts = format!(
            "helpful synapses: {} (fallback {}), helpful neurons: {} (fallback {}), coordinated-structural: {}, harmful synapse removals: {}",
            synapses.len(),
            fallbacks(&synapses),
            neurons.len(),
            fallbacks(&neurons),
            found.coordinated.len(),
            u8::from(found.harmful_synapse.is_some())
        );
        for (pass, what) in [(found.synapses, "synapse"), (found.neurons, "neuron")] {
            if let Some((all, returned)) = pass.and_then(|pass| pass.candidates) {
                counts += &format!(", {what} meta: found={all} returned={returned}");
            }
        }
        self.info(format_args!("candidate collection {counts}"));
        for synapse in &synapses {
            self.candidate("SYNAPSE", synapse);
        }
        for neuron in &neurons {
            self.candidate("NEURON", neuron);
        }
        if let Some(harmful) = &found.harmful_synapse {
            self.candidate("HARMFUL-SYNAPSE", &harmful.into());
        }
    }

    fn report_squashes(&self, took: f64, found: &squash_analysis::Findings) {
        let count = found.better.len();
        let summary = found.better.iter().map(|better| {
            format!(
                "{} {} -> {} expected: {}% error: {} -> {}",
                better.neuron_uuid,
                better.previous_squash,
                better.squash,
                to_fixed(better.expected_gain * 100.0, 1),
                to_fixed(better.current_error, 4),
                to_fixed(better.improved_error, 4)
            )
        });
        let summary = match summary.collect::<Vec<_>>().as_slice() {
            [] => String::new(),
            summary => format!(", Summary: {}", summary.join(",")),
        };
        self.info(format_args!(
            "analyze squashes time {} found {count} candidate{}{summary}",
            short(took),
            plural(count)
        ));
        for harmful in &found.harmful {
            self.candidate("HARMFUL-NEURON", &harmful.into());
        }
    }
}

/// A candidate, as far as the log is concerned.
struct Candidate {
    from: String,
    to: String,
    gain: f64,
    improved: u64,
    total: u64,
    comment: Option<String>,
}

impl From<&CandidateSynapseJson> for Candidate {
    fn from(synapse: &CandidateSynapseJson) -> Self {
        Self {
            from: synapse.from_neuron_uuid.clone(),
            to: synapse.to_neuron_uuid.clone(),
            gain: f64::from(synapse.expected_creature_score_gain),
            improved: synapse.improved_count.into(),
            total: synapse.total_count.into(),
            comment: synapse.comment.clone(),
        }
    }
}

impl From<&CandidateNeuronJson> for Candidate {
    fn from(neuron: &CandidateNeuronJson) -> Self {
        Self {
            from: neuron.source_neuron_uuid.clone(),
            to: neuron.target_neuron_uuid.clone(),
            gain: f64::from(neuron.expected_creature_score_gain),
            improved: neuron.improved_count.into(),
            total: neuron.total_count.into(),
            comment: neuron.comment.clone(),
        }
    }
}

/// Nobody has worked out what the creature gains without the neuron.
impl From<&HarmfulNeuron> for Candidate {
    fn from(harmful: &HarmfulNeuron) -> Self {
        Self {
            from: harmful.neuron_uuid.clone(),
            to: harmful.neuron_uuid.clone(),
            gain: 0.0,
            improved: harmful.records as u64,
            total: harmful.records as u64,
            comment: None,
        }
    }
}

/// How sure NEAT-AI-Discovery was of a candidate, going by its `comment`.
fn tag(comment: Option<&str>) -> &'static str {
    let comment = comment.unwrap_or_default().to_lowercase();
    if comment.contains("split-error") {
        "SPLIT-ERROR"
    } else if comment.contains("fallback") {
        "FALLBACK"
    } else {
        "CANDIDATE"
    }
}

fn plural(count: usize) -> &'static str {
    if count == 1 { "" } else { "s" }
}

#[cfg(test)]
mod tests;
