//! What the log is told about neurons that the analysis found nothing for.

use std::fmt::Write as _;

use neat_ai_discovery::{
    NeuronDiagnosticJson, NeuronDiagnosticReasonJson, SynapseDiagnosticJson,
    SynapseDiagnosticReasonJson,
};

use super::super::log::Log;
use crate::js_text::to_fixed;

/// How many neurons a line names.
const NAMED: usize = 10;

/// Why the analysis has no candidate for a neuron. NEAT-AI-Discovery says so in
/// one way for synapses and in another for neurons.
pub(super) struct Diagnostic<'a> {
    kind: &'static str,
    target: &'a str,
    reason: &'static str,
    evaluated: u32,
    with_samples: u32,
    target_records: usize,
    /// The best that was tried.
    best: Option<Attempt<'a>>,
}

struct Attempt<'a> {
    source: Option<&'a str>,
    orientation: Option<&'a str>,
    samples: Option<usize>,
    improved: Option<u32>,
    worsened: Option<u32>,
    gain: Option<f64>,
    threshold: Option<f64>,
    weight: Option<f64>,
}

impl<'a> From<&'a SynapseDiagnosticJson> for Diagnostic<'a> {
    fn from(diagnostic: &'a SynapseDiagnosticJson) -> Self {
        use SynapseDiagnosticReasonJson as Reason;
        let reason = match diagnostic.reason {
            Reason::NoEligibleSources => "No eligible upstream sources",
            Reason::NoDiagnostics => "No diagnostics recorded",
            Reason::NoSamples => "No aligned samples found",
            Reason::ZeroImprovement => "Zero net improvement observed",
            Reason::BelowThreshold => "Expected improvement below threshold",
            Reason::NoTargetRecords => "No records of the neuron itself",
        };
        Self {
            kind: "synapse",
            target: &diagnostic.target_neuron_uuid,
            reason,
            evaluated: diagnostic.evaluated_candidates,
            with_samples: diagnostic.candidates_with_samples,
            target_records: diagnostic.target_record_count,
            best: diagnostic.detail.as_ref().map(|detail| Attempt {
                source: detail.source_neuron_uuid.as_deref(),
                orientation: None,
                samples: detail.sample_count,
                improved: detail.improved_count,
                worsened: detail.worsened_count,
                gain: detail.expected_creature_error_reduction.map(f64::from),
                threshold: detail.threshold.map(f64::from),
                weight: detail.suggested_weight.map(f64::from),
            }),
        }
    }
}

impl<'a> From<&'a NeuronDiagnosticJson> for Diagnostic<'a> {
    fn from(diagnostic: &'a NeuronDiagnosticJson) -> Self {
        use NeuronDiagnosticReasonJson as Reason;
        let reason = match diagnostic.reason {
            Reason::NoEligibleSources => "No eligible upstream sources",
            Reason::NoDiagnostics => "No diagnostics recorded",
            Reason::NoSamples => "No aligned samples detected",
            Reason::NotEnoughActivations => "Not enough activations to evaluate",
            Reason::WeightDegenerate => "Degenerate outgoing weight",
            Reason::BelowThreshold => "Expected improvement below threshold",
            Reason::HiddenNeuronFiltered => "Hidden neurons are not looked at",
            Reason::InputNeuronFiltered => "Input neurons are not looked at",
            Reason::ConstantNeuronFiltered => "Constant neurons are not looked at",
            Reason::TargetRecordLoadFailed => "The neuron's own records could not be read",
        };
        Self {
            kind: "neuron",
            target: &diagnostic.target_neuron_uuid,
            reason,
            evaluated: diagnostic.evaluated_sources,
            with_samples: diagnostic.sources_with_samples,
            target_records: diagnostic.target_record_count,
            best: diagnostic.detail.as_ref().map(|detail| Attempt {
                source: detail.source_neuron_uuid.as_deref(),
                orientation: detail.orientation.as_deref(),
                samples: detail.sample_count,
                improved: detail.improved_count,
                worsened: detail.worsened_count,
                gain: detail.expected_creature_error_reduction.map(f64::from),
                threshold: detail.threshold.map(f64::from),
                weight: detail.outgoing_weight.map(f64::from),
            }),
        }
    }
}

/// Tells `log` that the search for synapses or neurons, whichever `kind` says,
/// found nothing for `neurons`, and why.
pub(super) fn nothing_found(
    log: &mut Log,
    kind: &str,
    neurons: &[&str],
    diagnostics: &[Diagnostic<'_>],
) {
    let mut named = neurons[..neurons.len().min(NAMED)].join(", ");
    if neurons.len() > NAMED {
        let _ = write!(named, " … (+{} more)", neurons.len() - NAMED);
    }
    log.warn(format!(
        "Rust {kind} analysis evaluated {} focus neuron(s) but found no improvements. Focus neurons: {named}",
        neurons.len()
    ));

    let Some(first) = diagnostics.first() else {
        log.warn(format!(
            "Rust {kind} analysis did not return diagnostic detail for the evaluated neurons."
        ));
        return;
    };
    for diagnostic in diagnostics {
        log.warn(diagnostic.line());
    }

    let evaluated: u64 = diagnostics.iter().map(|one| u64::from(one.evaluated)).sum();
    log.warn(if evaluated == 0 {
        format!(
            "Rust {kind} analysis reported zero evaluated candidates ({}).",
            first.reason
        )
    } else if let Some(best) = best(diagnostics) {
        format!("Rust {kind} analysis evaluated {evaluated} candidate(s); best improvement {best}")
    } else {
        format!(
            "Rust {kind} analysis evaluated {evaluated} candidate(s) but none produced usable improvement statistics."
        )
    });
}

impl Diagnostic<'_> {
    fn line(&self) -> String {
        let mut facts = vec![
            format!("evaluated={}", self.evaluated),
            format!("withSamples={}", self.with_samples),
            format!("targetRecords={}", self.target_records),
        ];
        if let Some(best) = &self.best {
            best.describe(
                &mut facts,
                if self.kind == "neuron" {
                    "outgoing"
                } else {
                    "weight"
                },
            );
        }
        format!(
            "Rust {} diagnostic for {}: {} ({})",
            self.kind,
            self.target,
            self.reason,
            facts.join(", ")
        )
    }
}

impl Attempt<'_> {
    fn describe(&self, facts: &mut Vec<String>, weight_name: &str) {
        let percent = |share: f64| to_fixed(share * 100.0, 2);
        facts.extend(self.source.map(|source| format!("source={source}")));
        facts.extend(self.orientation.map(|way| format!("orientation={way}")));
        facts.extend(self.samples.map(|samples| format!("samples={samples}")));
        if self.improved.is_some() || self.worsened.is_some() {
            facts.push(format!(
                "improved={}/worsened={}",
                self.improved.unwrap_or_default(),
                self.worsened.unwrap_or_default()
            ));
        }
        facts.extend(self.gain.map(|gain| format!("expected={}%", percent(gain))));
        let threshold = self.threshold.map(percent);
        facts.extend(threshold.map(|threshold| format!("threshold={threshold}%")));
        let weight = self.weight.map(|weight| to_fixed(weight, 4));
        facts.extend(weight.map(|weight| format!("{weight_name}={weight}")));
    }
}

/// The best that was tried for any neuron, and what it fell short of.
fn best(diagnostics: &[Diagnostic<'_>]) -> Option<String> {
    let tried = diagnostics.iter().filter_map(|diagnostic| {
        let best = diagnostic.best.as_ref()?;
        Some((best.gain?, best, diagnostic.target))
    });
    // The first of equals.
    let (gain, best, target) =
        tried.reduce(|best, other| if other.0 > best.0 { other } else { best })?;
    let percent = |share: f64| format!("{}%", to_fixed(share * 100.0, 4));
    let weight = best
        .weight
        .map(|weight| format!(" (weight {})", to_fixed(weight, 4)));
    let threshold = best.threshold.map(percent);
    Some(format!(
        "{} for {target}{} but threshold was {}.",
        percent(gain),
        weight.unwrap_or_default(),
        threshold.as_deref().unwrap_or("the configured threshold")
    ))
}
