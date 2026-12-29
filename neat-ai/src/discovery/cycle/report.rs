//! Telling a person how the creatures did.

use std::fmt::Display;
use std::io;
use std::path::PathBuf;

use jiff::Timestamp;
use neat_core::{JsonObject, JsonValue};

use super::archive::Archive;
use super::{Evaluated, Proposed, Run, object, string, text};
use crate::js_text::{to_fixed, to_precision};

/// The fewest decimals of a percentage.
const PERCENT_DECIMALS: i32 = 3;

/// The fewest figures of a percentage that are not leading zeros.
const PERCENT_FIGURES: i32 = 3;

/// The most decimals that a percentage can have.
const MOST_DECIMALS: i32 = 100;

/// How many percent of the error a change is worth a colour.
const NOTABLE_PERCENT: f64 = 0.05;

/// The codes of a terminal that start and end a style.
#[derive(Clone, Copy)]
enum Style {
    Bold,
    Red,
    Green,
    Yellow,
    Cyan,
}

/// How one creature did next to the one that was searched.
struct Compared<'a> {
    one: &'a Evaluated,
    score_delta: f64,
    improved: bool,
    error_delta: f64,
    error_percent: f64,
    file: Option<PathBuf>,
}

impl<'a> Compared<'a> {
    fn new(one: &'a Evaluated, original: &Evaluated) -> Self {
        let score_delta = one.score - original.score;
        let error_delta = original.error - one.error;
        Self {
            one,
            score_delta,
            improved: one.proposed.is_some() && score_delta > 0.0,
            error_delta,
            error_percent: if original.error != 0.0 {
                error_delta / original.error * 100.0
            } else if one.error == 0.0 {
                0.0
            } else {
                -100.0
            },
            file: None,
        }
    }

    fn kind(&self) -> Option<JsonValue> {
        let is_original = self.one.proposed.is_none();
        Some(string(if is_original { "original" } else { "candidate" }))
    }

    fn change(&self) -> Option<&'a JsonObject> {
        let proposed = self.one.proposed.as_ref();
        proposed.map(|proposed| &proposed.built.change)
    }

    fn detail(&self, name: &str) -> Option<JsonValue> {
        self.change()?.get(name).cloned()
    }

    fn label(&self) -> String {
        match &self.one.proposed {
            Some(proposed) => format!("candidate-{}", proposed.change_type()),
            None => "original".to_string(),
        }
    }

    /// What goes into the creature's file.
    fn with_creature(&self, creature: &JsonObject) -> JsonObject {
        object([
            ("kind", self.kind()),
            ("changeType", self.detail("type")),
            ("score", figure(self.one.score)),
            ("error", figure(self.one.error)),
            ("scoreDelta", figure(self.score_delta)),
            ("improved", Some(JsonValue::Bool(self.improved))),
            ("errorDelta", figure(self.error_delta)),
            ("errorDeltaPct", figure(self.error_percent)),
            ("creature", Some(JsonValue::Object(creature.clone()))),
        ])
    }

    /// What goes into the answer, and into the file on all of them.
    fn summary(&self) -> JsonObject {
        let file = self
            .file
            .as_ref()
            .map(|file| string(&file.to_string_lossy()));
        object([
            ("kind", self.kind()),
            ("changeType", self.detail("type")),
            ("description", self.detail("description")),
            ("score", figure(self.one.score)),
            ("error", figure(self.one.error)),
            ("scoreDelta", figure(self.score_delta)),
            ("improved", Some(JsonValue::Bool(self.improved))),
            ("archivePath", file),
            ("errorDelta", figure(self.error_delta)),
            ("errorDeltaPct", figure(self.error_percent)),
            ("neuronDetails", self.detail("neuronDetails")),
        ])
    }
}

/// How the changes of one type did.
struct Kind<'a> {
    change_type: &'a str,
    evaluated: usize,
    improved: usize,
    /// What those that helped gained together.
    gained: f64,
}

impl Kind<'_> {
    fn success_percent(&self) -> f64 {
        self.improved as f64 / self.evaluated as f64 * 100.0
    }

    fn average_gain(&self) -> f64 {
        if self.improved == 0 {
            return 0.0;
        }
        self.gained / self.improved as f64
    }
}

impl Run<'_> {
    /// Files and logs how each creature did. What cannot be written to a file is
    /// only said in the log, because the result does not depend on it.
    pub(super) fn report(&self, evaluated: &[Evaluated]) -> (Vec<JsonObject>, Option<PathBuf>) {
        let archive = Archive::new(&self.cycle.archive, self.id);
        let mut archive = self.done(archive, "create discovery candidate archive");
        let mut compared: Vec<_> = evaluated
            .iter()
            .map(|one| Compared::new(one, &evaluated[0]))
            .collect();
        if let Some(archive) = &mut archive {
            for one in &mut compared {
                let proposed = one.one.proposed.as_ref();
                let creature = proposed.map_or(&self.base, |proposed| &proposed.exported);
                let label = one.label();
                let creature = JsonValue::Object(one.with_creature(creature));
                let added = archive.add(&label, &creature);
                one.file = self.done(added, &format!("persist discovery candidate '{label}'"));
            }
        }
        let summaries: Vec<_> = compared.iter().map(Compared::summary).collect();
        if let Some(archive) = &mut archive {
            let all = summaries.iter().cloned().map(JsonValue::Object).collect();
            let added = archive.add("summary", &JsonValue::Array(all));
            self.done(added, "persist discovery evaluation summary");
        }
        if self.cycle.summarise {
            self.log_summary(compared);
        }

        let kinds = kinds(evaluated);
        if !kinds.is_empty() {
            self.say(format!(
                "Discovery {} candidate diagnostics:\n{}",
                self.id,
                table(&kinds)
            ));
            if let Some(archive) = &mut archive {
                let added = archive.add("diagnostics", &self.diagnostics(&kinds));
                self.done(added, "persist discovery diagnostics");
            }
        }
        let folder = archive.map(|archive| archive.folder().to_path_buf());
        (summaries, folder)
    }

    fn done<T>(&self, result: io::Result<T>, what: &str) -> Option<T> {
        result
            .inspect_err(|cause| self.warn(format!("Failed to {what}: {cause}")))
            .ok()
    }

    fn diagnostics(&self, kinds: &[Kind]) -> JsonValue {
        let mut types = JsonObject::default();
        for kind in kinds {
            let numbers = object([
                ("evaluated", figure(kind.evaluated as f64)),
                ("improved", figure(kind.improved as f64)),
                ("successRate", figure(kind.success_percent())),
                ("averageScoreDelta", figure(kind.average_gain())),
            ]);
            types.insert(kind.change_type, JsonValue::Object(numbers));
        }
        JsonValue::Object(object([
            ("discoveryID", Some(string(self.id))),
            ("timestamp", Some(string(&Timestamp::now().to_string()))),
            ("changeTypes", Some(JsonValue::Object(types))),
        ]))
    }

    /// Logs the creature that was searched, and then the others, the best first.
    fn log_summary(&self, mut compared: Vec<Compared>) {
        let title = format!("Discovery {} evaluation summary:", self.id);
        self.say(self.styled(Style::Bold, title));
        compared[1..].sort_by(|a, b| b.score_delta.total_cmp(&a.score_delta));
        for (at, one) in compared.iter().enumerate() {
            let error = to_precision(one.one.error, 6);
            let score = to_precision(one.one.score, 4);
            match &one.one.proposed {
                Some(proposed) => {
                    self.log_candidate(
                        one,
                        proposed,
                        &format!("error={error} score={score}"),
                        at == 1,
                    );
                }
                None => self.say(format!(
                    "  {}: error={error} score={score} {}",
                    self.styled(Style::Cyan, "Original creature"),
                    self.styled(Style::Cyan, "baseline"),
                )),
            }
            if let Some(file) = &one.file {
                self.say(format!("    Saved creature at {}", file.display()));
            }
        }
    }

    fn log_candidate(&self, one: &Compared, proposed: &Proposed, figures: &str, is_best: bool) {
        let change = &proposed.built.change;
        let details = change.get("neuronDetails").and_then(JsonValue::as_object);
        let not_empty = |text: &&str| !text.is_empty();
        let description = text(change, "description").filter(not_empty);
        let description = description.map_or_else(String::new, |text| format!(" {text}"));
        let added = details.and_then(|details| text(details, "addedNeuronShortID"));
        let added = added.filter(not_empty);
        let added = added.map_or_else(String::new, |id| format!(" [{id}]"));
        let verdict = if one.improved {
            self.styled(Style::Green, "✓improved")
        } else {
            self.styled(Style::Yellow, "no-improvement")
        };
        let mut error = self.percent(one.error_percent);
        if one.error_delta != 0.0 {
            error = format!("Δerr={} ({error})", signed(one.error_delta));
        }
        let best = if is_best {
            self.styled(Style::Bold, self.styled(Style::Cyan, " ★BEST"))
        } else {
            String::new()
        };
        self.say(format!(
            "  Candidate ({}){description}{added}: {figures} Δscore={} {verdict} {error}{best}",
            proposed.change_type(),
            signed(one.score_delta),
        ));

        if let Some(details) = details {
            let mark = if is_best { "★ " } else { "  " };
            let name = |name| text(details, name).unwrap_or("undefined");
            let value = |name| {
                let value = details.get(name).and_then(JsonValue::as_number);
                to_fixed(value.unwrap_or(f64::NAN), 3)
            };
            self.say(format!(
                "    {mark}neuron: from={} to={} squash={} inW={} outW={} bias={}",
                name("fromNeuronUuid"),
                name("toNeuronUuid"),
                name("squash"),
                value("incomingWeight"),
                value("outgoingWeight"),
                value("bias"),
            ));
        }
    }

    /// `percent` in the colour of what it means.
    fn percent(&self, percent: f64) -> String {
        if !percent.is_finite() {
            return self.styled(Style::Yellow, "±0.000%");
        }
        let style = if percent > NOTABLE_PERCENT {
            Style::Green
        } else if percent < -NOTABLE_PERCENT {
            Style::Red
        } else {
            Style::Yellow
        };
        self.styled(style, percentage(percent))
    }

    fn styled(&self, style: Style, text: impl Display) -> String {
        if !self.cycle.colours {
            return text.to_string();
        }
        let (start, end) = match style {
            Style::Bold => (1, 22),
            Style::Red => (31, 39),
            Style::Green => (32, 39),
            Style::Yellow => (33, 39),
            Style::Cyan => (36, 39),
        };
        format!("\x1b[{start}m{text}\x1b[{end}m")
    }
}

fn figure(value: f64) -> Option<JsonValue> {
    Some(JsonValue::Number(value))
}

fn signed(value: f64) -> String {
    let sign = if value >= 0.0 { "+" } else { "" };
    format!("{sign}{}", to_precision(value, 3))
}

/// `percent` with enough decimals to tell a small one from nothing.
fn percentage(percent: f64) -> String {
    let sign = if percent >= 0.0 { "+" } else { "-" };
    // Where the first figure is, counted from the point.
    let exponent = if percent == 0.0 {
        0
    } else {
        percent.abs().log10().floor() as i32
    };
    let decimals = (PERCENT_FIGURES - 1 - exponent).clamp(PERCENT_DECIMALS, MOST_DECIMALS);
    format!("{sign}{}%", to_fixed(percent.abs(), decimals as usize))
}

/// How each type of change did, by where it first is.
fn kinds(evaluated: &[Evaluated]) -> Vec<Kind<'_>> {
    let mut kinds: Vec<Kind> = Vec::new();
    for one in evaluated {
        let Some(proposed) = &one.proposed else {
            continue;
        };
        let change_type = proposed.change_type();
        let at = kinds
            .iter()
            .position(|kind| kind.change_type == change_type);
        let at = at.unwrap_or_else(|| {
            kinds.push(Kind {
                change_type,
                evaluated: 0,
                improved: 0,
                gained: 0.0,
            });
            kinds.len() - 1
        });
        let kind = &mut kinds[at];
        kind.evaluated += 1;
        let gain = one.score - evaluated[0].score;
        if gain > 0.0 {
            kind.improved += 1;
            kind.gained += gain;
        }
    }
    kinds
}

fn table(kinds: &[Kind]) -> String {
    let mut table = String::from(
        "  Change Type                  | Evaluated | Improved | Success Rate | Avg Score Delta\n  \
         -----------------------------|-----------|----------|--------------|----------------",
    );
    for kind in kinds {
        let rate = format!("{}%", to_fixed(kind.success_percent(), 1));
        let gain = kind.average_gain();
        let gain = if gain > 0.0 {
            signed(gain)
        } else {
            "—".into()
        };
        table.push_str(&format!(
            "\n  {:29} | {:>9} | {:>8} | {rate:>13} | {gain:>15}",
            kind.change_type, kind.evaluated, kind.improved
        ));
    }
    table
}
