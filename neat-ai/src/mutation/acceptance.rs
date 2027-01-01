//! Whether a change of weights and biases is kept: one that makes them smaller always,
//! one that makes them larger by chance, and less often as the run cools
//! (Metropolis-Hastings). What it does to the score plays no part.

use std::collections::{HashMap, VecDeque};

use super::Random;
use crate::discovery::log::Log;
use crate::js_text::to_fixed;
use crate::options::Mcmc;
use crate::species::Genus;

/// Generations whose acceptance is averaged.
const REMEMBERED: usize = 10;

/// What a change is measured against.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Measure {
    /// Nothing: as it is.
    Absolute,
    /// How widely the scores of its species are spread.
    Spread,
    /// The changes proposed before it.
    Rank,
}

/// How widely the scores of a generation are spread.
#[derive(Debug, Clone, Default)]
pub(super) struct Spreads {
    all: f64,
    /// By species, for each creature that has one.
    by_creature: HashMap<String, f64>,
}

impl Spreads {
    /// How the `scores` of `creatures` are spread, those of a species together when it
    /// has at least so many `enough`. The scores go by place in `genus`.
    pub(super) fn of(genus: &Genus, creatures: &[String], scores: &[f64], enough: u64) -> Self {
        let within: HashMap<&str, f64> = genus
            .species()
            .iter()
            .filter_map(|species| {
                let scores = species.members.iter().map(|&place| scores[place]);
                let known = scores.clone().filter(|score| score.is_finite()).count();
                let spread = spread(scores).filter(|_| known as u64 >= enough)?;
                Some((species.key.as_str(), spread))
            })
            .collect();
        let of_creature = |uuid: &String| {
            let place = genus.place_of(uuid)?;
            let key = genus.species_of(place).key.as_str();
            let spread = within.get(key).filter(|_| scores[place].is_finite())?;
            Some((uuid.clone(), *spread))
        };
        Self {
            all: spread(scores.iter().copied()).unwrap_or_default(),
            by_creature: creatures.iter().filter_map(of_creature).collect(),
        }
    }

    fn around(&self, uuid: Option<&str>) -> f64 {
        let own = uuid.and_then(|uuid| self.by_creature.get(uuid));
        own.copied().unwrap_or(self.all)
    }
}

/// What a generation has proposed.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Decisions {
    pub(super) accepted: u32,
    pub(super) rejected: u32,
}

impl Decisions {
    pub(super) const fn count(&mut self, is_accepted: bool) {
        if is_accepted {
            self.accepted += 1;
        } else {
            self.rejected += 1;
        }
    }

    pub(super) const fn proposed(self) -> u32 {
        self.accepted + self.rejected
    }

    /// The part accepted. None of nothing.
    fn rate(self) -> f64 {
        f64::from(self.accepted) / f64::from(self.proposed().max(1))
    }
}

/// What decides whether a change is kept.
#[derive(Debug, Clone)]
pub(super) struct Acceptance {
    rules: Mcmc,
    measure: Measure,
    temperature: f64,
    decisions: Decisions,
    /// The part accepted in each of the latest generations.
    rates: VecDeque<f64>,
    /// The latest changes proposed.
    proposed: VecDeque<f64>,
    spreads: Spreads,
}

impl Acceptance {
    pub(super) fn new(rules: Mcmc) -> Self {
        let measure = match rules.mcmc_advantage_mode.as_str() {
            "groupRelative" => Measure::Spread,
            "rankShaped" => Measure::Rank,
            _ => Measure::Absolute,
        };
        Self {
            measure,
            temperature: rules.initial_temperature,
            decisions: Decisions::default(),
            rates: VecDeque::new(),
            proposed: VecDeque::new(),
            spreads: Spreads::default(),
            rules,
        }
    }

    pub(super) const fn temperature(&self) -> f64 {
        self.temperature
    }

    /// Whether to keep a change that costs `cost` more, and what that comes to beside
    /// what it is measured against. `uuid` is the creature's own.
    pub(super) fn decide(
        &mut self,
        cost: f64,
        uuid: Option<&str>,
        random: Random<'_>,
    ) -> (bool, f64) {
        let measured = match self.measure {
            Measure::Absolute => cost,
            Measure::Spread => self.against_spread(cost, uuid),
            Measure::Rank => self.against_proposed(cost),
        };
        // Drawn whether it is needed or not.
        let draw = random();
        let is_kept = measured <= 0.0
            || (self.temperature > 0.0 && draw < (-measured / self.temperature).exp());
        self.decisions.count(is_kept);
        (is_kept, measured)
    }

    fn against_spread(&self, cost: f64, uuid: Option<&str>) -> f64 {
        if !cost.is_finite() {
            return 0.0;
        }
        let clip = self.rules.advantage_clip;
        (cost / (self.spreads.around(uuid) + self.rules.advantage_eps)).clamp(-clip, clip)
    }

    /// A gain as it is, and a loss as the part of the losses before it that were no
    /// greater.
    fn against_proposed(&mut self, cost: f64) -> f64 {
        if !cost.is_finite() {
            return 0.0;
        }
        let losses = self.proposed.iter().filter(|&&before| before > 0.0);
        let (no_greater, all) = losses.fold((0.0, 0.0), |(no_greater, all), &before| {
            (no_greater + f64::from(before <= cost), all + 1.0)
        });
        if self.proposed.len() >= self.rules.rank_shaping_window as usize {
            self.proposed.pop_front();
        }
        self.proposed.push_back(cost);
        if cost <= 0.0 {
            cost
        } else if all == 0.0 {
            0.5
        } else {
            (no_greater + 0.5) / (all + 1.0)
        }
    }

    /// Whether changes are measured against how scores are spread.
    pub(super) fn needs_spreads(&self) -> bool {
        self.measure == Measure::Spread
    }

    /// What to measure the next changes against.
    pub(super) fn set_spreads(&mut self, spreads: Spreads) {
        self.spreads = spreads;
    }

    /// Ends a generation of so many `species`: the run cools, or warms up again when
    /// creatures have become too alike, and then moves towards the part of the changes
    /// that should be accepted.
    pub(super) fn cool(&mut self, species: usize, log: &mut Log) {
        let Mcmc {
            initial_temperature: highest,
            min_temperature: lowest,
            ..
        } = self.rules;
        let before = self.temperature;
        let diversity = &self.rules.diversity_aware_mcmc;
        let too_alike = diversity.enabled && (species as u64) < diversity.min_species;
        self.temperature = if too_alike {
            (before * diversity.reheat_factor).min(highest)
        } else {
            (before * self.rules.cooling_rate).max(lowest)
        };

        let decisions = std::mem::take(&mut self.decisions);
        self.rates.push_back(decisions.rate());
        if self.rates.len() > REMEMBERED {
            self.rates.pop_front();
        }
        let smoothed = self.rates.iter().sum::<f64>() / self.rates.len() as f64;
        let off = smoothed - self.rules.target_acceptance_rate;
        let step = self.rules.adjustment_rate;
        let adjusted = if off > self.rules.tolerance_rate {
            self.temperature * (1.0 - step)
        } else if off < -self.rules.tolerance_rate {
            self.temperature * (1.0 + step)
        } else {
            self.temperature
        };
        self.temperature = adjusted.min(highest).max(lowest);

        let now = self.temperature;
        if decisions.proposed() == 0 {
            let (before, now) = (to_fixed(before, 6), to_fixed(now, 6));
            log.info(format!("[MCMC] Temperature: {before} → {now}"));
            return;
        }
        log.info(format!(
            "[MCMC] Gen: temp={}, acceptance={}% (smoothed={}%), proposed={}, accepted={}, \
             rejected={}",
            to_fixed(now, 4),
            to_fixed(decisions.rate() * 100.0, 1),
            to_fixed(smoothed * 100.0, 1),
            decisions.proposed(),
            decisions.accepted,
            decisions.rejected,
        ));
    }
}

/// How far those of `scores` that are numbers are from their mean. `None` when they
/// are all the same.
fn spread(scores: impl Iterator<Item = f64> + Clone) -> Option<f64> {
    let known = scores.filter(|score| score.is_finite());
    let count = known.clone().count() as f64;
    let mean = known.clone().sum::<f64>() / count;
    let off: f64 = known.map(|score| (score - mean).powi(2)).sum();
    let spread = (off / count).sqrt();
    (spread > 0.0 && spread.is_finite()).then_some(spread)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::options::DiversityAwareMcmc;
    use crate::options::Value;
    use crate::species::Build;

    fn rules(mode: &str) -> Mcmc {
        Mcmc {
            enabled: true,
            mcmc_advantage_mode: mode.to_string(),
            ..Mcmc::read(&Value::Undefined).unwrap()
        }
    }

    fn decide(acceptance: &mut Acceptance, cost: f64, draw: f64) -> (bool, f64) {
        acceptance.decide(cost, None, &mut || draw)
    }

    #[test]
    fn a_gain_is_always_kept_and_a_loss_by_chance() {
        let mut absolute = Acceptance::new(rules("absolute"));
        assert_eq!(decide(&mut absolute, -0.5, 0.999), (true, -0.5));
        assert_eq!(decide(&mut absolute, 0.0, 0.999), (true, 0.0));
        // At a temperature of 1 a loss of 0.5 is kept 60.7% of the time.
        assert_eq!(decide(&mut absolute, 0.5, 0.606), (true, 0.5));
        assert_eq!(decide(&mut absolute, 0.5, 0.607), (false, 0.5));
        absolute.temperature = 0.1;
        assert_eq!(decide(&mut absolute, 0.5, 0.0067), (true, 0.5));
        assert_eq!(decide(&mut absolute, 0.5, 0.0068), (false, 0.5));
        assert!(!decide(&mut absolute, f64::NAN, 0.0).0);
        let expected = Decisions {
            accepted: 4,
            rejected: 3,
        };
        assert_eq!(absolute.decisions, expected);
    }

    #[test]
    fn a_draw_is_taken_for_every_change() {
        let mut absolute = Acceptance::new(rules("absolute"));
        let mut drawn = 0;
        for cost in [-1.0, 0.0, 1.0] {
            absolute.decide(cost, None, &mut || {
                drawn += 1;
                0.5
            });
        }
        assert_eq!(drawn, 3);
    }

    #[test]
    fn a_loss_is_ranked_among_the_losses_before_it() {
        let mut ranked = Acceptance::new(rules("rankShaped"));
        let mut measured = |cost| decide(&mut ranked, cost, 0.0).1;
        assert_eq!(measured(3.0), 0.5);
        assert_eq!(measured(5.0), 0.75);
        assert_eq!(measured(-2.0), -2.0);
        assert_eq!(measured(1.0), 0.5 / 3.0);
        // The one that is the same counts as no greater.
        assert_eq!(measured(3.0), 2.5 / 4.0);
        assert_eq!(measured(f64::INFINITY), 0.0);
        assert_eq!(measured(100.0), 4.5 / 5.0);
    }

    #[test]
    fn only_the_latest_changes_are_ranked_against() {
        let rules = Mcmc {
            rank_shaping_window: 2,
            ..rules("rankShaped")
        };
        let mut ranked = Acceptance::new(rules);
        for cost in [1.0, 2.0, 3.0] {
            decide(&mut ranked, cost, 0.0);
        }
        // 1 is forgotten.
        assert_eq!(decide(&mut ranked, 1.5, 0.0).1, 0.5 / 3.0);
    }

    #[test]
    fn a_loss_is_measured_against_the_spread_of_its_species() {
        let mut genus = Genus::default();
        let uuids: Vec<_> = (0..7).map(|at| format!("creature-{at}")).collect();
        for (at, uuid) in uuids.iter().enumerate() {
            let build = Build {
                neurons: if at < 4 { 10 } else { 900 },
                ..Build::default()
            };
            genus.add(uuid, &build);
        }
        assert_eq!(genus.species().len(), 2);
        let scores = [1.0, 1.0, 3.0, 3.0, 10.0, 20.0, f64::NAN];
        let spreads = Spreads::of(&genus, &uuids, &scores, 4);
        let known = [1.0, 1.0, 3.0, 3.0, 10.0, 20.0];
        let all = spread(known.into_iter()).unwrap();
        assert_eq!(spreads.around(Some("creature-2")), 1.0);
        // Two scores are too few, so theirs is that of all.
        assert_eq!(spreads.around(Some("creature-4")), all);
        assert_eq!(spreads.around(Some("a child")), all);
        assert_eq!(spreads.around(None), all);

        let mut relative = Acceptance::new(rules("groupRelative"));
        assert!(relative.needs_spreads());
        relative.set_spreads(spreads);
        let mut measured = |cost, uuid| relative.decide(cost, uuid, &mut || 0.0).1;
        assert_eq!(measured(2.0, Some("creature-0")), 2.0 / (1.0 + 1e-8));
        assert_eq!(measured(2.0, None), 2.0 / (all + 1e-8));
        assert_eq!(measured(1e9, None), 10.0);
        assert_eq!(measured(-1e9, None), -10.0);
        assert_eq!(measured(f64::NAN, None), 0.0);
    }

    #[test]
    fn scores_that_are_all_the_same_have_no_spread() {
        assert_eq!(spread([2.0, 2.0].into_iter()), None);
        assert_eq!(spread([].into_iter()), None);
        assert_eq!(spread([f64::NAN, 1.0, 3.0].into_iter()), Some(1.0));
        // Then a loss is as large as it can be.
        let mut relative = Acceptance::new(rules("groupRelative"));
        assert_eq!(decide(&mut relative, 0.001, 0.0).1, 10.0);
    }

    /// The temperature after a generation of so many species, that kept so many.
    fn cooled(from: f64, species: usize, accepted: u32, rejected: u32) -> (f64, String) {
        let mut acceptance = Acceptance::new(rules("absolute"));
        acceptance.temperature = from;
        acceptance.decisions = Decisions { accepted, rejected };
        let mut log = Log::default();
        acceptance.cool(species, &mut log);
        assert_eq!(acceptance.decisions, Decisions::default());
        assert_eq!(log.lines.len(), 1);
        (acceptance.temperature(), log.lines.remove(0).text)
    }

    #[test]
    fn the_run_cools_and_moves_towards_its_target() {
        let line =
            |temperature: &str, rest: &str| format!("[MCMC] Gen: temp={temperature}, {rest}");
        // 25% is close enough to 23.4%.
        let (now, said) = cooled(0.5, 9, 1, 3);
        assert_eq!(now, 0.5 * 0.995);
        let rest = "acceptance=25.0% (smoothed=25.0%), proposed=4, accepted=1, rejected=3";
        assert_eq!(said, line("0.4975", rest));
        // Too many kept cools it further, and too few warms it.
        assert_eq!(cooled(0.5, 9, 3, 1).0, 0.5 * 0.995 * 0.98);
        assert_eq!(cooled(0.5, 9, 0, 4).0, 0.5 * 0.995 * 1.02);
        // A generation that proposed nothing kept none.
        let (now, said) = cooled(0.5, 9, 0, 0);
        assert_eq!(now, 0.5 * 0.995 * 1.02);
        assert_eq!(said, "[MCMC] Temperature: 0.500000 → 0.507450");
        assert_eq!(cooled(0.01, 9, 4, 0).0, 0.01);
        assert_eq!(cooled(1.0, 9, 0, 4).0, 1.0);
    }

    #[test]
    fn too_few_species_warm_the_run_again() {
        assert_eq!(cooled(0.4, 3, 1, 3).0, 0.4 * 1.5);
        assert_eq!(cooled(0.9, 3, 1, 3).0, 1.0);
        let mut acceptance = Acceptance::new(Mcmc {
            diversity_aware_mcmc: DiversityAwareMcmc {
                enabled: false,
                ..DiversityAwareMcmc::read(&Value::Undefined).unwrap()
            },
            ..rules("absolute")
        });
        acceptance.decisions = Decisions {
            accepted: 1,
            rejected: 3,
        };
        acceptance.cool(0, &mut Log::default());
        assert_eq!(acceptance.temperature(), 0.995);
    }

    #[test]
    fn the_part_accepted_is_averaged_over_ten_generations() {
        let mut acceptance = Acceptance::new(rules("absolute"));
        for generation in 0..12 {
            acceptance.decisions = Decisions {
                accepted: u32::from(generation < 7),
                rejected: 0,
            };
            acceptance.cool(9, &mut Log::default());
        }
        assert_eq!(acceptance.rates.len(), 10);
        assert_eq!(acceptance.rates.iter().sum::<f64>(), 5.0);
    }
}
