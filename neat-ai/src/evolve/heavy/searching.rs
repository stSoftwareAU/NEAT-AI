//! Searches for a better structure of a creature while the generations go on.

use std::path::{Path, PathBuf};

use neat_ai_backpropagation::system_epoch_ms;
use neat_core::{Creature, JsonObject, JsonValue};

use super::Means;
use super::minutes::{Budget, Parts, for_size, left_of_task};
use crate::Error;
use crate::colour::Style;
use crate::discovery::construction::in_workshop;
use crate::discovery::proposals::synapse;
use crate::discovery::recording::ChunkSize;
use crate::discovery::search::{self, Control, Limits, Outcome, Search};
use crate::evolve::corpus::Corpus;
use crate::evolve::events::{Discovered, Notes};
use crate::evolve::last_eight;
use crate::evolve::member::Member;
use crate::evolve::results::Found;
use crate::identity::neuron_ids;
use crate::js_text::{number, to_fixed, trim};
use crate::options::FocusNeuron;
use crate::random::Numbers;

#[cfg(test)]
mod tests;

const MINUTE: f64 = 60_000.0;
/// The most minutes that one step takes.
const LONGEST: f64 = 60.0;
/// Where the searches make their folders, unless the options say.
const FOLDER: &str = ".discovery";

/// One search to do.
#[derive(Debug, Clone)]
pub(super) struct Order {
    /// The creature to improve.
    pub source: Member,
    /// How many minutes it has.
    pub parts: Parts,
    /// When all has to end, in milliseconds since the Unix epoch.
    pub hard_deadline: Option<f64>,
    /// For what the search draws.
    pub seed: Option<u32>,
}

impl Means {
    /// How long a search on `source` may record and analyse, when the run has so many
    /// `minutes` for it.
    pub(super) fn time_to_search(&self, source: &Member, minutes: f64, notes: &Notes) -> Parts {
        let structure = source.creature().structure();
        let neurons = structure.input + structure.neurons.len();
        let synapses = structure.synapses.len();
        let for_size = for_size(neurons, synapses);
        let left = left_of_task(&self.environment, system_epoch_ms() as f64);
        let budget = Budget::of(minutes, left);
        let config = &self.config;
        let parts = budget.divide(
            config.discovery_record_time_out_minutes.min(for_size),
            config.discovery_analysis_timeout_minutes,
        );
        notes.detail(|| {
            let short = |minutes| to_fixed(minutes, 2);
            let cut = if budget.is_cut {
                " (clamped by task budget)"
            } else {
                ""
            };
            format!(
                "[Neat] Adaptive discovery timeout: {}m (neurons={neurons}, \
                 synapses={synapses}), effective={}m, analysis={}m, total={}m of {}m budget{cut}",
                short(for_size),
                short(parts.recording),
                short(parts.analysis),
                short(parts.recording + parts.analysis),
                number(budget.minutes),
            )
        });
        parts
    }

    /// Searches in the data of `corpus`, and adds the synapses that were found to the creature of `order`.
    /// `control` has the log, and can stop it.
    ///
    /// # Errors
    ///
    /// When the search failed or was stopped.
    pub(super) fn search(
        &self,
        corpus: &Corpus,
        order: &Order,
        control: &Control,
    ) -> Result<Found, Error> {
        let started = system_epoch_ms();
        let numbers = Numbers::new(order.seed);
        let search = self.searching(corpus, order, numbers.step_seed());
        let found = search.run(control)?;
        let ms = system_epoch_ms().saturating_sub(started) as f64;
        let id = &search.id;
        let name = self.colours.paint(Style::Blue, last_eight(id));
        let say = |text: String| {
            if self.config.verbose {
                control.say(text);
            }
        };
        let seconds = to_fixed(ms / 1_000.0, 1);
        say(format!(
            "[Neat] Discovery completed for {name} after {seconds}s"
        ));

        let proposals: Vec<_> = found.synapses.iter().map(synapse).collect();
        let better = self.improved(&search, &proposals, &numbers, control);
        if better.is_some() {
            let count = proposals.len();
            say(format!(
                "[Neat] Built improved creature from discovery {name} with {count} synapses added"
            ));
        }
        Ok(Found {
            outcome: outcome(found.outcome, better.is_some()),
            candidates: found.synapses.len()
                + usize::from(found.harmful_synapse.is_some())
                + found.squashes.len(),
            id: search.id,
            ms,
            creature: better,
        })
    }

    /// The creature of `search` with the `synapses` added that it can have, if any.
    fn improved(
        &self,
        search: &Search,
        synapses: &[JsonValue],
        numbers: &Numbers,
        control: &Control,
    ) -> Option<Creature> {
        let synapses: Vec<&JsonObject> = synapses.iter().filter_map(JsonValue::as_object).collect();
        let failures = self.config.discovery_failure_cache_dir.as_deref();
        let failures = failures.map(Path::new);
        let mut better = in_workshop(numbers, control, &search.id, failures, |shop| {
            shop.add_synapses(&search.creature, &synapses)
        })?;
        better.tags_mut().set("approach", "discovered");
        better.tags_mut().set("discoveryID", &search.id);
        Some(better)
    }

    fn searching(&self, corpus: &Corpus, order: &Order, seed: Option<u32>) -> Search {
        let config = &self.config;
        let folder = config.discovery_base_directory.as_deref();
        let time = |minutes: f64| minutes.min(LONGEST) * MINUTE;
        let memory = &config.memory;
        Search {
            creature: order.source.shared(),
            id: order.source.uuid().to_owned(),
            data: corpus.folder.clone(),
            folder: PathBuf::from(folder.unwrap_or(FOLDER)),
            keep_files: config.discovery_disable_cleanup,
            reuse_recording: config.discovery_skip_record_phase,
            sample_rate: config.discovery_sample_rate,
            chunk: ChunkSize {
                batch: config.discovery_batch_size as usize,
                records: config.discovery_rust_flush_records.max(1) as usize,
                bytes: config.discovery_rust_flush_bytes.max(1.0) as usize,
            },
            minimum_coverage: config.discovery_min_record_coverage,
            recording_time: time(order.parts.recording),
            analysis_time: time(order.parts.analysis),
            hard_deadline: order.hard_deadline,
            neurons: config.discovery_max_neurons as usize,
            neurons_at_a_time: config.discovery_analysis_chunk_size as usize,
            time_per_analysis: config.discovery_analysis_per_chunk_max_ms,
            neurons_first: uuids_of(
                order.source.creature(),
                &config.discovery_focus_neuron_uuids,
            ),
            cost_of_growth: config.cost_of_growth,
            cost_name: config.cost_name.clone(),
            memory: Limits {
                enabled: memory.enabled,
                warning: memory.warning_threshold,
                critical: memory.critical_threshold,
                process: memory.native_budget_bytes as f64,
                analysis_mb: memory.max_analysis_memory_mb as f64,
            },
            gpu: self.gpu.clone(),
            verbose: config.verbose || config.log > 0,
            seed,
        }
    }
}

/// What the run tells the outside of a search that ended this way.
const fn outcome(ended: search::Outcome, is_better: bool) -> Discovered {
    match ended {
        Outcome::HeapAborted => Discovered::HeapCriticalSkip,
        _ if is_better => Discovered::Improved,
        Outcome::Completed => Discovered::NoChange,
        _ => Discovered::AnalysisIncomplete,
    }
}

/// The UUIDs of the `neurons` that the options name. What is no neuron of `creature`
/// stays as it is, and the search says that it does not know it.
fn uuids_of(creature: &Creature, neurons: &[FocusNeuron]) -> Vec<String> {
    let structure = creature.structure();
    let inputs = || (0..structure.input).map(|input| format!("input-{input}"));
    let others = || structure.neurons.iter().map(|neuron| neuron.uuid.clone());
    let numbered = |id: f64| {
        let mut all = inputs().chain(others()).zip(neuron_ids(structure));
        all.find(|(_, own)| *own == id).map(|(uuid, _)| uuid)
    };
    let uuids = neurons.iter().map(|neuron| match neuron {
        FocusNeuron::Id(id) => numbered(*id).unwrap_or_else(|| number(*id)),
        FocusNeuron::Uuid(uuid) => {
            let uuid = trim(uuid);
            let is_known = inputs().chain(others()).any(|own| own == uuid);
            let id = if is_known { None } else { uuid.parse().ok() };
            id.and_then(numbered).unwrap_or_else(|| uuid.to_owned())
        }
    });
    uuids.filter(|uuid| !uuid.is_empty()).collect()
}
