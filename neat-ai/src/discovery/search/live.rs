//! The steps of a search, on the recording of a real creature.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use jiff::Timestamp;
use neat_ai_discovery::RemovalCandidateJson;
use neat_core::Creature;

use super::control::Control;
use super::forced::Forced;
use super::memory::{self, Limits};
use super::now;
use super::passes::{Chosen, Steps};
use super::voice::Voice;
use super::waiting::{LeftBehind, Timed};
use crate::Error;
use crate::discovery::analysis::{self, NeuronAnalysis};
use crate::discovery::focus::FocusSelection;
use crate::discovery::focus_trace::Trace;
use crate::discovery::log::Level::Warn;
use crate::discovery::squash_analysis::{self, SquashAnalysis};
use crate::js_text::to_fixed;
use crate::random::Numbers;

/// How many neurons a line in the log names, with their weights and without.
const WEIGHED: usize = 5;
const NAMED: usize = 10;

/// What the steps go by.
pub(super) struct Live<'a> {
    pub(super) voice: Voice<'a>,
    pub(super) control: &'a Control,
    pub(super) creature: Arc<Creature>,
    /// The folder of the search.
    pub(super) folder: &'a Path,
    /// The recording, if anything was recorded.
    pub(super) recording: Option<PathBuf>,
    /// The error of each neuron over the recording. There are none when nothing
    /// was recorded.
    pub(super) errors: Arc<Vec<(String, f64)>>,
    pub(super) forced: Forced,
    pub(super) limits: Limits,
    pub(super) memory_budget_mb: Option<f64>,
    pub(super) cost_name: &'a str,
    pub(super) cost_of_growth: f64,
    /// The lifecycle of the process that has the GPU, or why there is none.
    pub(super) gpu: Result<u64, &'a str>,
    /// When the search has to end.
    pub(super) deadline: f64,
    pub(super) last: Option<Selection>,
    pub(super) removals: Vec<RemovalCandidateJson>,
    pub(super) numbers: Numbers,
    /// The steps that nobody waits for any more.
    pub(super) left_behind: LeftBehind,
}

/// How the neurons of a pass were chosen, for the log.
#[derive(Debug)]
pub(super) struct Selection {
    mode: &'static str,
    reason: &'static str,
    neurons: Vec<(String, Option<f64>)>,
    total_weight: Option<f64>,
}

impl Steps for Live<'_> {
    fn now(&self) -> f64 {
        now()
    }

    fn memory_is_short(&mut self) -> bool {
        self.limits.is_short(&self.control.usage())
    }

    fn memory(&self) -> String {
        memory::describe(&self.control.usage())
    }

    fn choose(
        &mut self,
        tried: &HashSet<String>,
        count: usize,
        retry: Option<usize>,
        patience: f64,
    ) -> Result<Timed<Chosen>, Error> {
        self.control.go_on()?;
        self.last = None;
        let neurons = self.forced.next(count, &self.voice);
        if !neurons.is_empty() {
            self.last = Some(Selection {
                mode: "forced",
                reason: "forced focus override",
                neurons: neurons.iter().map(|uuid| (uuid.clone(), None)).collect(),
                total_weight: None,
            });
            let concentration = None;
            return Ok(Timed::Done(Chosen {
                neurons,
                concentration,
            }));
        }
        let errors = Arc::clone(&self.errors);
        let recording = self.recording.clone().filter(|_| !errors.is_empty());
        let Some(recording) = recording else {
            let text = "No recorded data to choose neurons from.";
            self.voice.journal.say(Warn, text);
            return Ok(Timed::Done(Chosen::default()));
        };

        let creature = Arc::clone(&self.creature);
        let folder = self.folder.to_path_buf();
        let id = self.voice.id.to_string();
        let cost_of_growth = self.cost_of_growth;
        let numbers = self.numbers.clone();
        let tried = tried.clone();
        let choose = move || {
            let errors = errors.iter().map(|(uuid, error)| (uuid.as_str(), *error));
            let errors: HashMap<_, _> = errors.collect();
            let selection = FocusSelection {
                creature: &creature,
                recording: &recording,
                recorded_errors: &errors,
                tried: &tried,
                count,
                cost_of_growth,
                random: &mut || numbers.next(),
            };
            let mut focus = selection.run()?;
            Trace {
                folder: &folder,
                discovery_id: &id,
                cost_of_growth,
                retry,
                now: Timestamp::now(),
            }
            .note(&mut focus);
            Ok(focus)
        };
        let Timed::Done(focus) = self.left_behind.wait_for(patience, choose, || {}) else {
            return Ok(Timed::LeftBehind);
        };
        let focus = focus?;

        let weighed = focus.method.is_weighed();
        let neurons = focus.chosen.iter().map(|&at| {
            let weight = weighed.then(|| focus.weights[at]);
            (focus.viable[at].neuron_uuid.clone(), weight)
        });
        let neurons: Vec<_> = neurons.collect();
        let chosen = Chosen {
            neurons: neurons.iter().map(|(uuid, _)| uuid.clone()).collect(),
            concentration: weighed.then(|| focus.concentration()),
        };
        self.last = Some(Selection {
            mode: focus.method.mode(),
            reason: focus.method.reason(),
            neurons,
            total_weight: weighed.then(|| focus.total_weight()),
        });
        self.voice.relay(focus.log);
        if !focus.removals.is_empty() {
            self.removals = focus.removals;
        }
        Ok(Timed::Done(chosen))
    }

    fn analyse(
        &mut self,
        neurons: &[String],
        deadline: Option<f64>,
        patience: f64,
    ) -> Result<Timed<Option<analysis::Findings>>, Error> {
        self.control.go_on()?;
        let (recording, lifecycle) = match (self.recording.clone(), self.gpu) {
            (Some(recording), Ok(lifecycle)) => (recording, lifecycle),
            (None, _) => {
                self.unavailable(neurons, "there is no recording");
                return Ok(Timed::Done(None));
            }
            (_, Err(reason)) => {
                self.unavailable(neurons, reason);
                return Ok(Timed::Done(None));
            }
        };
        let deadline = deadline.map_or(self.deadline, |deadline| deadline.min(self.deadline));
        let creature = Arc::clone(&self.creature);
        let uuids = neurons.to_vec();
        let memory_budget_mb = self.memory_budget_mb;
        let cost_name = self.cost_name.to_string();
        let analyse = move || {
            let uuids: Vec<_> = uuids.iter().map(String::as_str).collect();
            NeuronAnalysis {
                creature: &creature,
                recording: &recording,
                neurons: &uuids,
                deadline: Some(deadline),
                memory_budget_mb,
                cost_name: &cost_name,
                gpu_lifecycle: Some(lifecycle),
            }
            .run()
        };
        let (limits, control) = (self.limits, self.control);
        let mut cancelled = false;
        let findings = self.left_behind.wait_for(patience, analyse, || {
            cancelled = cancelled || memory::relieve(&limits, control.usage(), &control.journal);
        });
        let Timed::Done(findings) = findings else {
            return Ok(Timed::LeftBehind);
        };
        let findings = match findings {
            Ok(_) if cancelled => {
                Err("analysis cancelled by memory pressure; no candidates returned".to_string())
            }
            Ok(findings) => Ok(findings),
            Err(cause) => Err(cause.to_string()),
        };
        match findings {
            Ok(mut findings) => {
                let log = std::mem::take(&mut findings.log);
                if self.voice.verbose && !log.lines.is_empty() {
                    self.voice.relay(log);
                    self.details(neurons);
                }
                Ok(Timed::Done(Some(findings)))
            }
            Err(reason) => {
                self.unavailable(neurons, &reason);
                Ok(Timed::Done(None))
            }
        }
    }

    fn analyse_squashes(
        &mut self,
        neurons: &[String],
        deadline: f64,
        patience: f64,
    ) -> Result<Timed<squash_analysis::Findings>, Error> {
        self.control.go_on()?;
        let Some(recording) = self.recording.clone() else {
            return Ok(Timed::Done(squash_analysis::Findings::default()));
        };
        let creature = Arc::clone(&self.creature);
        let uuids = neurons.to_vec();
        let numbers = self.numbers.clone();
        let analyse = move || {
            SquashAnalysis {
                creature: &creature,
                // The creature has not run yet, so nobody knows them.
                activations: &[],
                recording: &recording,
                time_is_up: &|| now() >= deadline,
                random: &mut || numbers.next(),
            }
            .run(uuids.iter().map(String::as_str))
        };
        let Timed::Done(findings) = self.left_behind.wait_for(patience, analyse, || {}) else {
            return Ok(Timed::LeftBehind);
        };
        let mut findings = findings?;
        self.voice.relay(std::mem::take(&mut findings.log));
        Ok(Timed::Done(findings))
    }

    fn removals(&mut self) -> Vec<RemovalCandidateJson> {
        std::mem::take(&mut self.removals)
    }
}

impl Live<'_> {
    fn unavailable(&self, neurons: &[String], reason: &str) {
        let mut preview = neurons[..neurons.len().min(NAMED)].join(", ");
        if neurons.len() > NAMED {
            preview += &format!(" … (+{} more)", neurons.len() - NAMED);
        }
        self.voice.step(
            Warn,
            format_args!(
                "Rust synapse/neuron analysis unavailable ({reason}) for focus neuron(s): {preview}"
            ),
        );
        self.details(neurons);
    }

    /// Logs how `neurons` were chosen.
    fn details(&self, neurons: &[String]) {
        let chosen = |last: &&Selection| last.neurons.iter().map(|(uuid, _)| uuid).eq(neurons);
        let Some(last) = self.last.as_ref().filter(chosen) else {
            let neurons = neurons.join(", ");
            let text = format!(
                "Focus selection summary unavailable for synapse/neuron analysis (focus={neurons})"
            );
            self.voice.step(Warn, text);
            return;
        };
        let named = last.neurons.iter().take(WEIGHED);
        let named = named.map(|(uuid, weight)| match weight {
            Some(weight) => format!("{uuid} (weight {})", to_fixed(*weight, 4)),
            None => uuid.clone(),
        });
        let mut named = named.collect::<Vec<_>>().join(", ");
        if last.neurons.len() > WEIGHED {
            named += ", …";
        }
        if let Some(total) = last.total_weight {
            named += &format!(" totalWeight={}", to_fixed(total, 4));
        }
        let Selection { mode, reason, .. } = last;
        self.voice.step(
            Warn,
            format_args!(
                "Focus selection [{mode}] ({reason}) for synapse/neuron analysis: {named}"
            ),
        );
    }
}
