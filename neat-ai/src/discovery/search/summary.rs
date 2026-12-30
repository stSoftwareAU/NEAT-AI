//! What a search came to, in a form that people can read.

use std::fmt;

use super::duration::{full, short};
use super::passes::{Effort, Found};
use crate::js_text::grouped;

/// The sums of one search. Times are in milliseconds.
#[derive(Debug, Default)]
pub(super) struct Summary<'a> {
    pub(super) id: &'a str,
    pub(super) records: usize,
    pub(super) files: usize,
    /// Making the folder.
    pub(super) starting: f64,
    /// Going through the files.
    pub(super) reading: f64,
    /// From the start to the end of the recording.
    pub(super) recording: f64,
    pub(super) effort: Effort,
    pub(super) candidates: Candidates,
    pub(super) cleanup: f64,
    pub(super) total: f64,
}

/// How many candidates there are of each kind.
#[derive(Debug, Default)]
pub(super) struct Candidates {
    synapses: usize,
    neurons: usize,
    coordinated: usize,
    harmful_synapses: usize,
    harmful_neurons: usize,
    squashes: usize,
    removals: usize,
}

impl From<&Found> for Candidates {
    fn from(found: &Found) -> Self {
        Self {
            synapses: found.synapses.len(),
            neurons: found.neurons.len(),
            coordinated: found.coordinated.len(),
            harmful_synapses: usize::from(found.harmful_synapse.is_some()),
            harmful_neurons: found.harmful_neurons.len(),
            squashes: found.squashes.len(),
            removals: found.removals.len(),
        }
    }
}

impl fmt::Display for Summary<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let line = "=".repeat(60);
        writeln!(
            f,
            "\n{line}\nDiscovery Performance Summary {}\n{line}\n",
            self.id
        )?;

        writeln!(f, "📊 Record Phase:")?;
        count(f, "Records processed", self.records)?;
        count(f, "Files processed", self.files)?;
        time(f, "Initialization", self.starting)?;
        time(f, "File processing", self.reading)?;
        writeln!(f, "  Total record phase: {}", full(self.recording))?;
        let pace = per_second(self.records, self.recording);
        writeln!(f, "  Records/sec: {pace}\n")?;

        let effort = &self.effort;
        writeln!(f, "🔍 Analysis Phase:")?;
        count(f, "Neurons analyzed", effort.neurons)?;
        count(f, "Retry attempts", effort.retries)?;
        time(f, "Focus selection", effort.choosing)?;
        time(f, "Rust combined analysis", effort.analysis)?;
        time(f, "Squash analysis", effort.squashes)?;
        writeln!(f, "  Total analysis phase: {}", full(effort.total))?;
        let pace = per_second(effort.neurons, effort.total);
        writeln!(f, "  Neurons/sec: {pace}\n")?;

        let found = &self.candidates;
        writeln!(f, "🎯 Candidates Found:")?;
        count(f, "Helpful synapses", found.synapses)?;
        count(f, "Helpful neurons", found.neurons)?;
        count(f, "Coordinated structural", found.coordinated)?;
        count(f, "Harmful synapses", found.harmful_synapses)?;
        count(f, "Harmful neurons", found.harmful_neurons)?;
        count(f, "Squash changes", found.squashes)?;
        count(f, "Removal candidates", found.removals)?;

        writeln!(f, "\n⏱️  Overall:")?;
        time(f, "Cleanup", self.cleanup)?;
        writeln!(f, "  Total time: {}\n{line}", full(self.total))
    }
}

fn count(f: &mut fmt::Formatter<'_>, what: &str, count: usize) -> fmt::Result {
    writeln!(f, "  {what}: {}", grouped(count))
}

/// A time that is worth telling.
fn time(f: &mut fmt::Formatter<'_>, what: &str, time: f64) -> fmt::Result {
    if time > 0.0 {
        writeln!(f, "  {what}: {}", short(time))?;
    }
    Ok(())
}

fn per_second(count: usize, time: f64) -> String {
    if time > 0.0 {
        let pace = count as f64 / time * 1000.0;
        grouped((pace + 0.5).floor() as usize)
    } else {
        "n/a".to_string()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn a_summary_reads_as_the_typescripts_did() {
        let cases = include_str!("../../../../test/fixtures/discovery/search/steps.json");
        let cases: Value = serde_json::from_str(cases).expect("JSON");
        let summaries = cases["summaries"].as_array().expect("the summaries");
        assert_eq!(summaries.len(), 2);
        for summary in summaries {
            let time = |name: &str| summary["stats"][name].as_f64().expect(name);
            let count = |name| time(name) as usize;
            let ours = Summary {
                id: "ID",
                records: count("recordsProcessed"),
                files: count("filesProcessed"),
                starting: time("initializationTime"),
                reading: time("fileProcessingTime"),
                recording: time("recordPhaseTime"),
                effort: Effort {
                    neurons: count("neuronsAnalyzed"),
                    retries: count("retryAttempts"),
                    total: time("analysisPhaseTime"),
                    choosing: time("focusSelectionTime"),
                    analysis: time("rustCombinedAnalysisTime"),
                    squashes: time("squashAnalysisTime"),
                },
                candidates: Candidates {
                    synapses: count("helpfulSynapseCount"),
                    neurons: count("helpfulNeuronCount"),
                    coordinated: count("coordinatedStructuralCount"),
                    harmful_synapses: count("harmfulSynapseCount"),
                    harmful_neurons: count("harmfulNeuronCount"),
                    squashes: count("squashCount"),
                    removals: count("removalCount"),
                },
                cleanup: time("cleanupTime"),
                total: time("totalTime"),
            };
            let theirs = summary["text"].as_str().expect("the text");
            assert_eq!(ours.to_string(), theirs);
        }
    }
}
