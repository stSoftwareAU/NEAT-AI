//! Choosing the neurons that an analysis looks at.
//!
//! Looking at every neuron takes too long. So a few are drawn at random, and
//! those that could take away more of the error are drawn more often.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use neat_ai_discovery::{RankFocusNeuronsInput, RemovalCandidateJson, rank_focus_neurons_typed};
use neat_core::Creature;

use super::engine;
use super::log::{Level, Log};
use crate::Error;
use crate::js_text::{number, to_fixed};
use crate::random::shuffle;

/// The ranking gives at least this many neurons that were not looked at yet, for
/// the draw to have a choice.
const RANKED: usize = 64;

/// The largest part of all the weight that one neuron may have.
const LARGEST_SHARE: f64 = 0.25;

/// How many of the chosen neurons the log names.
const NAMED: usize = 3;

/// A neuron that could be looked at.
#[derive(Debug, Clone, PartialEq)]
pub struct Ranked {
    /// The neuron.
    pub neuron_uuid: String,
    /// Its absolute error, over all that was recorded.
    pub total_error: f64,
    /// How much of what it gives reaches the outputs, from 0 to 1.
    pub impact: f64,
}

impl Ranked {
    /// How much of the error could go.
    pub fn potential(&self) -> f64 {
        self.total_error * self.impact
    }
}

/// How the neurons were chosen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    /// None could take away more error than a new neuron costs.
    NoneViable,
    /// There were no more than were asked for.
    All,
    /// Drawn, by how much of the error each could take away.
    Weighted,
    /// Drawn, all with the same chance, because no neuron has a weight.
    Random,
}

impl Method {
    /// Its name in the answer and in the log.
    pub(crate) const fn mode(self) -> &'static str {
        match self {
            Self::NoneViable | Self::All => "all",
            Self::Weighted => "weighted",
            Self::Random => "random",
        }
    }

    /// Why it was this one.
    pub(crate) const fn reason(self) -> &'static str {
        match self {
            Self::NoneViable => "no viable neurons for add mode",
            Self::All => "all viable neurons selected",
            Self::Weighted => "error x impact weighting",
            Self::Random => "random selection due to zero total weight",
        }
    }

    /// Whether the neurons have weights that mean something.
    pub(crate) const fn is_weighed(self) -> bool {
        matches!(self, Self::All | Self::Weighted)
    }
}

/// The neurons to look at.
#[derive(Debug)]
pub struct Focus {
    /// How they were chosen.
    pub method: Method,
    /// Every neuron that would have been worth it, in the order of the ranking.
    pub viable: Vec<Ranked>,
    /// The weight of each of these in the draw.
    pub weights: Vec<f64>,
    /// The places in [`viable`](Self::viable) of the chosen ones, in the order
    /// that they were drawn.
    pub chosen: Vec<usize>,
    /// Neurons that the creature may do without.
    pub removals: Vec<RemovalCandidateJson>,
    /// What there is to say about it.
    pub log: Log,
}

impl Focus {
    /// What all the weights add up to.
    pub fn total_weight(&self) -> f64 {
        self.weights.iter().sum()
    }

    /// The part of the total that the heaviest neuron has.
    pub fn concentration(&self) -> f64 {
        concentration(&self.weights)
    }
}

/// What the choice is made from.
pub struct FocusSelection<'a> {
    /// The creature that was recorded.
    pub creature: &'a Creature,
    /// The recording.
    pub recording: &'a Path,
    /// The absolute error of each neuron, over all that was recorded, by UUID.
    pub recorded_errors: &'a HashMap<&'a str, f64>,
    /// The neurons that were looked at already, by UUID. They are not chosen again.
    pub tried: &'a HashSet<String>,
    /// How many neurons to choose, one or more.
    pub count: usize,
    /// How much error a change has to take away to be worth it.
    pub cost_of_growth: f64,
    /// A number from 0 up to 1.
    pub random: &'a mut dyn FnMut() -> f64,
}

impl std::fmt::Debug for FocusSelection<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FocusSelection")
            .field("recording", &self.recording)
            .field("count", &self.count)
            .field("cost_of_growth", &self.cost_of_growth)
            .finish_non_exhaustive()
    }
}

impl FocusSelection<'_> {
    /// Chooses the neurons.
    pub fn run(self) -> Result<Focus, Error> {
        if self.count == 0 {
            return Err(Error::invalid("there is no choosing 0 neurons"));
        }
        let mut log = Log::default();
        let (mut viable, removals) = self.rank(&mut log)?;
        let ranked = viable.len();
        let cost = self.cost_of_growth;
        viable.retain(|neuron| neuron.potential() >= cost);
        if ranked == 0 {
            // All had their turn.
        } else if viable.is_empty() {
            // After the first pass this is how a search ends that had time for all.
            let (level, left) = if self.tried.is_empty() {
                (Level::Warn, "")
            } else {
                (Level::Info, " that are left")
            };
            log.say(
                level,
                format!(
                    "All {ranked} neurons{left} have potentialErrorReduction below costOfGrowth \
                     ({}). No viable neurons for add mode.",
                    number(cost)
                ),
            );
        } else if viable.len() < ranked {
            log.say(
                Level::Debug,
                format!(
                    "Filtered {} neurons (potentialErrorReduction < costOfGrowth), costOfGrowth={}",
                    ranked - viable.len(),
                    number(cost)
                ),
            );
        }

        let weights = weights(&viable, cost, &mut log);
        let (method, chosen) = if viable.is_empty() {
            (Method::NoneViable, vec![])
        } else if viable.len() <= self.count {
            (Method::All, (0..viable.len()).collect())
        } else if weights.iter().sum::<f64>() > 0.0 {
            (Method::Weighted, draw(&weights, self.count, self.random))
        } else {
            log.warn(
                "No neuron has a weight in the draw. All have the same chance to be chosen instead.",
            );
            let mut places: Vec<_> = (0..viable.len()).collect();
            shuffle(&mut places, self.random);
            places.truncate(self.count);
            (Method::Random, places)
        };
        if method == Method::Weighted {
            let named = chosen.iter().take(NAMED).map(|&at| {
                let weight = to_fixed(weights[at], 4);
                format!("{} (weight {weight})", viable[at].neuron_uuid)
            });
            let more = if chosen.len() > NAMED { ", …" } else { "" };
            log.info(format!(
                "Weighted error x impact selection prioritised: {}{more}",
                named.collect::<Vec<_>>().join(", ")
            ));
        }
        Ok(Focus {
            method,
            viable,
            weights,
            chosen,
            removals,
            log,
        })
    }

    /// Ranks the neurons by their impact, and finds those that may go.
    fn rank(&self, log: &mut Log) -> Result<(Vec<Ranked>, Vec<RemovalCandidateJson>), Error> {
        let recording = self.recording.to_str();
        let recording = recording.ok_or_else(|| Error::invalid("the recording's path is odd"))?;
        let answer = rank_focus_neurons_typed(RankFocusNeuronsInput {
            parquet_file: recording.to_string(),
            creature: engine::creature(self.creature),
            max_results: Some(self.count.max(RANKED) + self.tried.len()),
            cost_of_growth: None,
            task_descriptor: None,
            analysis_deadline_ms: None,
            epochs_since_last_accepted_candidate: None,
            focus_selection_cursor: None,
            focus_set_size: None,
            max_analysis_memory_mb: None,
        });
        if !answer.success {
            let cause = answer.error.as_deref().unwrap_or("no reason given");
            return Err(Error::invalid(format!(
                "the neurons cannot be ranked: {cause}"
            )));
        }
        let ranked = answer.neurons.unwrap_or_default().into_iter();
        // The ranking knows the creature's shape alone, so the error has to come
        // from the recording.
        let mut ranked: Vec<_> = ranked
            .map(|neuron| Ranked {
                total_error: self.error(&neuron.neuron_uuid),
                neuron_uuid: neuron.neuron_uuid,
                impact: f64::from(neuron.impact),
            })
            .collect();
        let removals = answer.removal_candidates.unwrap_or_default();
        log.say(
            Level::Debug,
            format!(
                "Focus ranking returned {} of {} neuron(s) in {}ms.",
                ranked.len(),
                answer.total_neurons.unwrap_or(ranked.len()),
                answer.duration_ms.unwrap_or_default()
            ),
        );
        // They are left out before the draw. Their weights would take most of it, and
        // a pass that draws nothing new ends the search.
        ranked.retain(|neuron| !self.tried.contains(&neuron.neuron_uuid));
        if !ranked.is_empty() && ranked.iter().all(|neuron| neuron.total_error == 0.0) {
            log.warn(format!(
                "Focus ranking returned {} neuron(s), and none of them has a recorded error; \
                 error-weighted selection cannot rank them.",
                ranked.len()
            ));
        }
        if !removals.is_empty() {
            let more = if removals.len() == 1 { "" } else { "s" };
            log.info(format!(
                "Found {} removal candidate{more} (impact below costOfGrowth)",
                removals.len()
            ));
        }
        Ok((ranked, removals))
    }

    fn error(&self, uuid: &str) -> f64 {
        let error = self.recorded_errors.get(uuid).copied();
        let error = error.filter(|error| error.is_finite() && *error > 0.0);
        error.unwrap_or_default()
    }
}

/// The weight of each neuron in the draw: how much error could go beyond the
/// `cost`, squared. One alone could then have nearly every draw, so none keeps
/// more than its [`LARGEST_SHARE`].
fn weights(viable: &[Ranked], cost: f64, log: &mut Log) -> Vec<f64> {
    let raw = viable.iter().map(|neuron| {
        let gain = (neuron.potential() - cost).max(cost);
        gain * gain
    });
    let raw: Vec<_> = raw.collect();
    let capped = cap(&raw);
    let (before, after) = (concentration(&raw), concentration(&capped));
    if before > after {
        log.say(
            Level::Debug,
            format!(
                "Diversity floor reduced weight concentration from {} to {} (N={})",
                to_fixed(before, 4),
                to_fixed(after, 4),
                raw.len()
            ),
        );
    }
    capped
}

/// Cuts the heaviest weights down until none has more than its
/// [`LARGEST_SHARE`] of the total. The others stay as they are. When there are
/// too few neurons for that, all that have a weight get the same.
fn cap(raw: &[f64]) -> Vec<f64> {
    let usable = raw.iter().copied();
    let mut falling: Vec<_> = usable.filter(|raw| raw.is_finite() && *raw > 0.0).collect();
    falling.sort_unstable_by(|one, other| other.total_cmp(one));
    let limit = (0..falling.len()).find_map(|cut| {
        // With the first `cut` at the limit, each of them has its share of a
        // total that the rest make up.
        let rest: f64 = falling[cut..].iter().sum();
        let limit = LARGEST_SHARE * rest / (1.0 - LARGEST_SHARE * cut as f64);
        (falling[cut] <= limit).then_some(limit)
    });
    let limit = limit.or(falling.last().copied()).unwrap_or_default();
    let weights = raw.iter();
    weights
        .map(|weight| {
            if weight.is_finite() {
                weight.min(limit)
            } else {
                0.0
            }
        })
        .collect()
}

fn concentration(weights: &[f64]) -> f64 {
    let weights = weights.iter().filter(|weight| weight.is_finite());
    let (total, heaviest) = weights.fold((0.0, 0.0_f64), |(total, heaviest), &weight| {
        (total + weight, heaviest.max(weight))
    });
    if total > 0.0 { heaviest / total } else { 0.0 }
}

/// Draws `count` different places by their `weights`. When the draw keeps
/// coming to the same ones, the rest are filled up with any others.
fn draw(weights: &[f64], count: usize, random: &mut dyn FnMut() -> f64) -> Vec<usize> {
    let total: f64 = weights.iter().sum();
    let patience = (weights.len() * 3).min(count * 5);
    let mut chosen = Vec::with_capacity(count);
    let mut in_vain = 0;
    while chosen.len() < count && in_vain <= patience {
        let drawn = random() * total;
        let mut reached = 0.0;
        let hit = weights.iter().position(|weight| {
            reached += weight;
            drawn <= reached
        });
        match hit {
            Some(at) if !chosen.contains(&at) => {
                chosen.push(at);
                in_vain = 0;
            }
            _ => in_vain += 1,
        }
    }
    let mut others: Vec<_> = (0..weights.len())
        .filter(|at| !chosen.contains(at))
        .collect();
    if chosen.len() < count {
        shuffle(&mut others, random);
        others.truncate(count - chosen.len());
        chosen.append(&mut others);
    }
    chosen
}
