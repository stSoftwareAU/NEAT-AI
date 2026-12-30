//! Looking for a better activation function, from what discovery recorded.
//!
//! A record holds what went into a neuron, what came out, and how far off that
//! was. So each function can be tried on what went in, without running the
//! creature again.

use std::path::Path;
use std::time::Instant;

use neat_ai_discovery::parquet_format::read_records_from_parquet;
use neat_ai_discovery::types::DiscoverRecord;
use neat_core::range::apply_limit_range;
use neat_core::{
    Creature, SquashType, apply_derivative, apply_squash, parse_squash_name, squash_name,
};

use super::log::Log;
use super::neuron_impact::NeuronImpact;
use crate::Error;
use crate::js_text::to_exponential;

/// A neuron whose error is above this has gone wrong, and no other activation
/// function will put it right.
const BEYOND_REASON: f64 = 1e10;

/// A function has to lower the error by more than this to count as better.
const BETTER: f64 = 0.0001;

/// How many records are gone through between two looks at the clock.
const BETWEEN_LOOKS: usize = 1024;

/// How many records the slope of a neuron's function is taken from.
const SLOPE_RECORDS: usize = 50;

/// A better activation function for a neuron.
#[derive(Debug, Clone, PartialEq)]
pub struct BetterSquash {
    /// The neuron.
    pub neuron_uuid: String,
    /// The function that it has.
    pub previous_squash: String,
    /// The function that it should have.
    pub squash: &'static str,
    /// How much better the creature may score.
    pub expected_gain: f64,
    /// The neuron's mean squared error with the new function.
    pub improved_error: f64,
    /// The neuron's mean squared error as it is.
    pub current_error: f64,
}

/// A neuron that has gone wrong and should go.
#[derive(Debug, Clone, PartialEq)]
pub struct HarmfulNeuron {
    /// The neuron.
    pub neuron_uuid: String,
    /// Its mean squared error.
    pub error: f64,
    /// How many records say so.
    pub records: usize,
    /// What it gave, on average.
    pub average_activation: f64,
}

/// What an analysis came to.
#[derive(Debug, Default)]
pub struct Findings {
    /// The better functions, in the order that the neurons were asked for.
    pub better: Vec<BetterSquash>,
    /// The neurons that should go, the worst first.
    pub harmful: Vec<HarmfulNeuron>,
    /// Whether the time ran out before every neuron was done.
    pub cut_short: bool,
    /// What there is to say about it.
    pub log: Log,
}

/// What an analysis works on.
pub struct SquashAnalysis<'a> {
    /// The creature that was recorded.
    pub creature: &'a Creature,
    /// What each neuron last gave: see [`NeuronImpact::new`].
    pub activations: &'a [f64],
    /// The recording.
    pub recording: &'a Path,
    /// Whether the time is up.
    pub time_is_up: &'a dyn Fn() -> bool,
    /// A number from 0 up to 1. It decides which of two equal functions wins.
    pub random: &'a mut dyn FnMut() -> f64,
}

impl std::fmt::Debug for SquashAnalysis<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SquashAnalysis")
            .field("recording", &self.recording)
            .finish_non_exhaustive()
    }
}

/// How the analysis of one neuron ended.
enum Outcome {
    Better(BetterSquash),
    Harmful(HarmfulNeuron),
    Nothing,
    /// The time was up at this stage.
    TimeUp(&'static str),
}

impl SquashAnalysis<'_> {
    /// Looks at each of `neurons`, named by their UUIDs.
    pub fn run<'n>(
        &mut self,
        neurons: impl IntoIterator<Item = &'n str>,
    ) -> Result<Findings, Error> {
        let mut findings = Findings::default();
        let impact = NeuronImpact::new(self.creature, self.activations);
        for uuid in neurons {
            let started = Instant::now();
            let outcome = self.neuron(uuid, &impact)?;
            let took = started.elapsed().as_millis();
            let said = match &outcome {
                Outcome::Better(_) | Outcome::Harmful(_) => "candidate",
                Outcome::Nothing => "none",
                Outcome::TimeUp(_) => "skipped-deadline",
            };
            let mut line =
                format!("[discovery-analysis] analysis=squash neuron={uuid} outcome={said}");
            if let Outcome::TimeUp(stage) = outcome {
                line += &format!(" stage={stage}");
            }
            findings.log.info(format!("{line} elapsedMs={took}"));
            match outcome {
                Outcome::Better(better) => findings.better.push(better),
                Outcome::Harmful(harmful) => {
                    findings.log.warn(format!(
                        "Neuron {uuid} should be removed: its error of {} is beyond reason ({}), \
                         so no other activation function will do.",
                        to_exponential(harmful.error, 2),
                        to_exponential(BEYOND_REASON, 2),
                    ));
                    findings.harmful.push(harmful);
                }
                Outcome::Nothing => {}
                Outcome::TimeUp(_) => findings.cut_short = true,
            }
        }
        let worst_first =
            |one: &HarmfulNeuron, other: &HarmfulNeuron| other.error.total_cmp(&one.error);
        findings.harmful.sort_by(worst_first);
        Ok(findings)
    }

    fn neuron(&mut self, uuid: &str, impact: &NeuronImpact) -> Result<Outcome, Error> {
        let named = |cause: &str| Error::invalid(format!("neuron {uuid} {cause}"));
        let neurons = &self.creature.structure().neurons;
        let neuron = neurons.iter().find(|neuron| neuron.uuid == uuid);
        let neuron = neuron.ok_or_else(|| named("is not in the creature"))?;
        let squash = neuron.squash.as_deref();
        let squash = squash.ok_or_else(|| named("has no activation function"))?;
        let current = parse_squash_name(squash).map_err(|cause| named(&cause.to_string()))?;
        let scored = match current {
            // Its inputs have parts to play, so no other function can stand in.
            SquashType::If => return Ok(Outcome::Nothing),
            // What was recorded as going in is what the aggregate made of it.
            squash if squash.is_aggregate() => SquashType::Identity,
            squash => squash,
        };
        if (self.time_is_up)() {
            return Ok(Outcome::TimeUp("before-load"));
        }
        let records = self.records(uuid)?;
        if (self.time_is_up)() {
            return Ok(Outcome::TimeUp("after-load"));
        }
        let compute = Compute {
            records: &records,
            time_is_up: self.time_is_up,
        };
        let Some(found) = compute.best(current, scored, self.random) else {
            return Ok(Outcome::TimeUp("compute"));
        };
        Ok(match found {
            Found::Harmful { error } => {
                let given = records.iter().map(|record| f64::from(record.activation));
                Outcome::Harmful(HarmfulNeuron {
                    neuron_uuid: uuid.to_string(),
                    error,
                    records: records.len(),
                    average_activation: mean(given.filter(|given| given.is_finite())),
                })
            }
            Found::Better(better) if better.improvement > 0.0 => {
                let trust = f64::min(0.5, 0.1 + records.len() as f64 / 40_000.0 * 0.4);
                let impact = impact.of(uuid, Some(usual_slope(&records, scored)));
                Outcome::Better(BetterSquash {
                    neuron_uuid: uuid.to_string(),
                    previous_squash: squash.to_string(),
                    squash: squash_name(better.squash),
                    expected_gain: better.improvement * trust * impact,
                    improved_error: better.error,
                    current_error: better.current_error,
                })
            }
            Found::Better(_) | Found::Nothing => Outcome::Nothing,
        })
    }

    /// What was recorded of a neuron, in the order that it was recorded in.
    fn records(&self, uuid: &str) -> Result<Vec<DiscoverRecord>, Error> {
        let unusable =
            |cause: String| Error::file(self.recording, &format!("reading neuron {uuid}"), cause);
        let path = self.recording.to_str();
        let path = path.ok_or_else(|| unusable("its name is not Unicode".to_string()))?;
        let records = read_records_from_parquet(path, uuid);
        let mut records = records.map_err(|cause| unusable(format!("{cause:#}")))?;
        records.sort_by_key(|record| record.obs_index);
        Ok(records)
    }
}

/// What trying the functions on one neuron's records came to.
enum Found {
    Better(Better),
    Harmful { error: f64 },
    Nothing,
}

struct Better {
    squash: SquashType,
    error: f64,
    current_error: f64,
    /// The part of the neuron's error that would go.
    improvement: f64,
}

/// The work on one neuron's records. It gives up, with `None`, when the time is
/// up.
struct Compute<'a> {
    records: &'a [DiscoverRecord],
    time_is_up: &'a dyn Fn() -> bool,
}

impl Compute<'_> {
    fn best(
        &self,
        current: SquashType,
        scored: SquashType,
        random: &mut dyn FnMut() -> f64,
    ) -> Option<Found> {
        // What the neuron should have given: its function at a value without the
        // error.
        let mut wanted = Vec::with_capacity(self.records.len());
        let current_error = self.mean_square(|record| {
            let ideal = squash(scored, value(record) + average_error(record));
            wanted.push(ideal);
            difference(ideal, record.activation)
        })?;
        if current_error > BEYOND_REASON {
            return Some(Found::Harmful {
                error: current_error,
            });
        }

        let mut best = None;
        let mut lowest = current_error;
        for candidate in shuffled(scalar_squashes(), random) {
            let mut wanted = wanted.iter();
            let error = self.mean_square(|record| {
                let ideal = *wanted.next().unwrap_or(&f32::NAN);
                difference(squash(candidate, value(record)), ideal)
            })?;
            if error < lowest - BETTER {
                lowest = error;
                best = Some(candidate);
            }
        }
        let Some(squash) = best.filter(|&best| best != current) else {
            return Some(Found::Nothing);
        };
        let by_activation = (current_error - lowest) / current_error;
        Some(Found::Better(Better {
            squash,
            error: lowest,
            current_error,
            improvement: by_activation.min(self.part_that_goes(squash, &wanted)?),
        }))
    }

    /// The mean of the squares of what `difference` gives. It is not a number
    /// when there are no records.
    fn mean_square(&self, mut difference: impl FnMut(&DiscoverRecord) -> f64) -> Option<f64> {
        let mut total = 0.0;
        for records in self.records.chunks(BETWEEN_LOOKS) {
            if (self.time_is_up)() {
                return None;
            }
            for record in records {
                total += difference(record).powi(2);
            }
        }
        Some(total / self.records.len() as f64)
    }

    /// How much closer `candidate` comes to what was wanted, as a part of the
    /// distance. The records with the largest errors count most.
    fn part_that_goes(&self, candidate: SquashType, wanted: &[f32]) -> Option<f64> {
        let (mut gained, mut errors) = (0.0, 0.0);
        let chunks = self.records.chunks(BETWEEN_LOOKS);
        for (records, wanted) in chunks.zip(wanted.chunks(BETWEEN_LOOKS)) {
            if (self.time_is_up)() {
                return None;
            }
            for (record, &wanted) in records.iter().zip(wanted) {
                let error = average_error(record).abs();
                let distance = difference(record.activation, wanted).abs();
                if distance > 1e-10 && error > 0.0 {
                    let left = difference(squash(candidate, value(record)), wanted).abs();
                    gained += (distance - left) / distance * error;
                    errors += error;
                }
            }
        }
        Some(if errors > 0.0 { gained / errors } else { 0.0 })
    }
}

/// The mean slope of the neuron's function, at values spread over the records.
fn usual_slope(records: &[DiscoverRecord], squash: SquashType) -> f64 {
    let step = (records.len() / SLOPE_RECORDS).max(1);
    let values = records.iter().step_by(step).map(value);
    let slopes = values
        .filter(|value| value.is_finite())
        .map(|value| f64::from(apply_derivative(squash, value as f32)).abs())
        .filter(|slope| slope.is_finite());
    let slopes: Vec<_> = slopes.take(SLOPE_RECORDS).collect();
    if slopes.is_empty() {
        1.0
    } else {
        mean(slopes.into_iter())
    }
}

/// What went into the neuron. A recording without it holds what came out, which
/// is the same for the functions that pass it on.
fn value(record: &DiscoverRecord) -> f64 {
    f64::from(record.value.unwrap_or(record.activation))
}

fn average_error(record: &DiscoverRecord) -> f64 {
    let errors = record.errors.iter().map(|&error| f64::from(error));
    mean(errors.filter(|error| error.is_finite()))
}

/// The mean of `numbers`, or 0 when there are none.
fn mean(numbers: impl Iterator<Item = f64>) -> f64 {
    let (total, count) = numbers.fold((0.0, 0_u32), |(total, count), number| {
        (total + number, count + 1)
    });
    if count > 0 {
        total / f64::from(count)
    } else {
        0.0
    }
}

fn difference(one: f32, other: f32) -> f64 {
    f64::from(one) - f64::from(other)
}

/// What a neuron with this function gives for `value`.
fn squash(squash: SquashType, value: f64) -> f32 {
    let value = if value.is_finite() { value } else { 0.0 };
    let value = value.clamp(f64::from(f32::MIN), f64::from(f32::MAX)) as f32;
    apply_limit_range(squash, apply_squash(squash, value))
}

/// Every function of one value.
fn scalar_squashes() -> Vec<SquashType> {
    // A code that names no function gives the first one again.
    let codes =
        (0..=u8::MAX).filter(|&code| code == 0 || SquashType::from(code) != SquashType::from(0));
    let all = codes.map(SquashType::from);
    all.filter(|squash| !squash.is_aggregate()).collect()
}

fn shuffled(mut squashes: Vec<SquashType>, random: &mut dyn FnMut() -> f64) -> Vec<SquashType> {
    for last in (1..squashes.len()).rev() {
        squashes.swap(last, (random() * (last + 1) as f64) as usize);
    }
    squashes
}
