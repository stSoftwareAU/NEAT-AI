//! The file beside a recording that says how the neurons to look at were
//! chosen, for whoever wants to know why.

use std::fs;
use std::path::{Path, PathBuf};

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};

use super::focus::{Focus, Method, Ranked};
use crate::Error;
use crate::js_text::{number, pretty, to_fixed};

/// What a [`Focus`] itself does not know.
#[derive(Debug)]
pub struct Trace<'a> {
    /// The folder of the recording.
    pub folder: &'a Path,
    /// The name of this run of discovery.
    pub discovery_id: &'a str,
    /// The cost of growth that the choice was made with.
    pub cost_of_growth: f64,
    /// How many choices were made before, if this is not the first.
    pub retry: Option<usize>,
    /// The time.
    pub now: Timestamp,
}

impl Trace<'_> {
    /// Writes the file. There is none when nothing could be chosen.
    pub fn write(&self, focus: &Focus) -> Result<Option<PathBuf>, Error> {
        if focus.method == Method::NoneViable {
            return Ok(None);
        }
        let name = match self.retry {
            Some(retry) => format!("focus-selection-retry-{retry}.json"),
            None => "focus-selection.json".to_string(),
        };
        let path = self.folder.join(name);
        fs::write(&path, pretty(&self.text(focus)))
            .map_err(|cause| Error::file(&path, "writing how the neurons were chosen", cause))?;
        Ok(Some(path))
    }

    /// Writes the file, and says so in the log of `focus`. Discovery can do
    /// without the file, so a failure only goes to the log.
    pub(crate) fn note(&self, focus: &mut Focus) {
        match self.write(focus) {
            Ok(Some(path)) => focus.log.info(format!(
                "Wrote focus selection analysis to {}",
                path.display()
            )),
            Ok(None) => {}
            Err(cause) => focus
                .log
                .warn(format!("Failed to write focus selection analysis: {cause}")),
        }
    }

    fn text(&self, focus: &Focus) -> JsonValue {
        let method = match focus.method {
            Method::All | Method::NoneViable => "all",
            Method::Weighted => "weighted",
            Method::Random => "random-fallback-zero",
        };
        let mut candidates: Vec<_> = focus.viable.iter().enumerate().collect();
        candidates.sort_by(|(_, one), (_, other)| other.potential().total_cmp(&one.potential()));
        let candidates = candidates
            .into_iter()
            .map(|(at, neuron)| candidate(neuron, focus.chosen.contains(&at)));
        let low = focus.viable.iter();
        let mut low: Vec<_> = low
            .filter(|neuron| neuron.impact < self.cost_of_growth)
            .collect();
        low.sort_by(|one, other| one.impact.total_cmp(&other.impact));
        let low = low.into_iter().map(|neuron| self.low_impact(neuron));

        let mut fields = vec![
            ("discoveryID", text(self.discovery_id)),
            ("timestamp", text(&self.now.to_string())),
            ("costOfGrowth", JsonValue::Number(self.cost_of_growth)),
            ("selectionMethod", text(method)),
            ("totalCandidates", count(focus.viable.len())),
            ("selectedCount", count(focus.chosen.len())),
            ("totalWeightedSum", JsonValue::Number(focus.total_weight())),
            (
                "weightConcentrationRatio",
                JsonValue::Number(focus.concentration()),
            ),
            ("candidates", JsonValue::Array(candidates.collect())),
            ("lowImpactNeurons", JsonValue::Array(low.collect())),
        ];
        if let Some(retry) = self.retry {
            fields.push(("retryNumber", count(retry)));
        }
        object(fields)
    }

    fn low_impact(&self, neuron: &Ranked) -> JsonValue {
        let reason = format!(
            "Impact {} < cost of growth {}",
            to_fixed(neuron.impact, 6),
            number(self.cost_of_growth)
        );
        object(vec![
            ("neuronUuid", text(&neuron.neuron_uuid)),
            ("impact", JsonValue::Number(neuron.impact)),
            (
                "activationAffectPct",
                JsonValue::Number(neuron.impact * 100.0),
            ),
            ("totalError", JsonValue::Number(neuron.total_error)),
            ("reason", text(&reason)),
        ])
    }
}

fn candidate(neuron: &Ranked, selected: bool) -> JsonValue {
    let potential = neuron.potential();
    object(vec![
        ("neuronUuid", text(&neuron.neuron_uuid)),
        ("totalError", JsonValue::Number(neuron.total_error)),
        ("impact", JsonValue::Number(neuron.impact)),
        ("potentialErrorReduction", JsonValue::Number(potential)),
        (
            "activationAffectPct",
            JsonValue::Number(neuron.impact * 100.0),
        ),
        ("weightedScore", JsonValue::Number(potential * potential)),
        ("selected", JsonValue::Bool(selected)),
    ])
}

fn object(fields: Vec<(&str, JsonValue)>) -> JsonValue {
    let fields = fields.into_iter();
    JsonValue::Object(JsonObject::from_pairs(
        fields.map(|(name, value)| (name.to_string(), value)),
    ))
}

fn text(text: &str) -> JsonValue {
    JsonValue::String(text.to_string())
}

fn count(count: usize) -> JsonValue {
    JsonValue::Number(count as f64)
}
