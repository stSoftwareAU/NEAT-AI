//! What the work beside the generations came to, and how it joins the population.

use neat_core::Creature;
use neat_core::creature_validate::ValidateOptions;

use super::events::{Discovered, Happening, Notes};
use super::member::Member;
use super::{first_eight, last_eight};
use crate::Error;
use crate::colour::Style;
use crate::discovery::replay::{self, Tried};
use crate::js_text::to_fixed;

#[cfg(test)]
mod tests;

/// A training that ended.
#[derive(Debug)]
pub(super) struct Trained {
    /// What it goes by in the log and in the creature's tags.
    pub id: String,
    /// The error of what it made. Without one nothing joins.
    pub error: f64,
    pub ms: f64,
    pub creature: Creature,
    /// Creatures with changes of weights that go less far, and further.
    pub backtracked: Option<Creature>,
    pub forward: Option<Creature>,
    /// The trained creature without what does nothing.
    pub compact: Option<Creature>,
}

/// A discovery that ended.
#[derive(Debug)]
pub(super) struct Found {
    pub id: String,
    pub outcome: Discovered,
    /// How many changes were proposed.
    pub candidates: usize,
    pub ms: f64,
    pub creature: Option<Creature>,
}

/// What ended since the last generation, in the order in which it did.
#[derive(Debug, Default)]
pub(super) struct Results {
    pub trained: Vec<Trained>,
    pub found: Vec<Found>,
    pub replayed: Vec<replay::Outcome>,
}

/// What joins a population.
#[derive(Debug, Default)]
pub(super) struct Merged {
    pub creatures: Vec<Member>,
    /// The trainings that they came from, and how long those took.
    pub trainings: Vec<(String, f64)>,
    pub discoveries: Vec<String>,
    pub replays: Vec<String>,
}

impl Results {
    /// How many there are.
    pub(super) const fn len(&self) -> usize {
        self.trained.len() + self.found.len() + self.replayed.len()
    }

    /// Whether there is a creature among them that would join the population.
    pub(super) fn has_creatures(&self) -> bool {
        let is_better = |one: &replay::Outcome| one.best().is_some() && one.original.is_some();
        self.trained.iter().any(|one| one.error.is_finite())
            || self.found.iter().any(|one| one.creature.is_some())
            || self.replayed.iter().any(is_better)
    }

    /// Makes creatures of the run out of them. `champion` is the creature that the
    /// discoveries started from.
    ///
    /// # Errors
    ///
    /// When a discovery made a creature that is broken.
    pub(super) fn merge(self, champion: &Member, notes: &Notes) -> Result<Merged, Error> {
        let blue = |text: &str| notes.colours().paint(Style::Blue, text);
        let mut merged = Merged::default();
        for training in self.trained.into_iter().rev() {
            if !training.error.is_finite() {
                continue;
            }
            let id = training.id;
            let mut join = |creature, approach: Option<&str>| {
                let mut member = Member::new(creature);
                if let Some(approach) = approach {
                    member.set_tag("approach", approach);
                    member.clear_memetic();
                    member.remove_tag("approach-logged");
                    member.set_tag("trainID", &id);
                    member.set_tag("trained", "YES");
                }
                merged.creatures.push(member);
            };
            join(training.creature, Some("trained"));
            for creature in training.backtracked.into_iter().chain(training.forward) {
                join(creature, None);
            }
            if let Some(creature) = training.compact {
                notes.detail(|| format!("Training {} compacted", blue(&id)));
                join(creature, Some("compact"));
            }
            merged.trainings.push((id, training.ms));
        }

        for found in self.found.into_iter().rev() {
            notes.happened(Happening::DiscoveryComplete {
                outcome: found.outcome,
                candidate_count: found.candidates,
                elapsed_ms: found.ms,
            });
            let Some(creature) = found.creature else {
                continue;
            };
            let member = Member::new(creature);
            check(champion, &member, &found.id, "discovered-creature-addition")?;
            notes.detail(|| {
                let uuid = blue(first_eight(member.uuid()));
                let from = blue(last_eight(&found.id));
                format!(
                    "[Neat] Added discovered creature {uuid} to population (from discovery {from})"
                )
            });
            merged.creatures.push(member);
            merged.discoveries.push(found.id);
        }

        for replayed in self.replayed {
            say_what_helped(&replayed, notes);
            let Some((best, original)) = replayed.best().zip(replayed.original) else {
                continue;
            };
            let id = best.key().unwrap_or("replay");
            let mut member = Member::new(best.creature.clone());
            member.set_tag("approach", "discovery-replay");
            check(champion, &member, id, "discovery-replay-addition")?;
            notes.detail(|| {
                let uuid = blue(first_eight(member.uuid()));
                let gain = to_fixed(best.score.score - original.score, 4);
                format!("[Neat] Added replayed creature {uuid} to population (score improvement: {gain})")
            });
            merged.creatures.push(member);
            merged.replays.push(id.to_owned());
        }
        Ok(merged)
    }
}

/// Fails when what a discovery `made` of `base` is broken. It has to be forward only
/// where `base` is.
fn check(base: &Member, made: &Member, id: &str, operation: &str) -> Result<(), Error> {
    let is_forward_only = |member: &Member| member.creature().structure().forward_only;
    let rules = ValidateOptions {
        forward_only: is_forward_only(base) || is_forward_only(made),
        ..ValidateOptions::default()
    };
    let Err(cause) = made.creature().validate(&rules) else {
        return Ok(());
    };
    let describe = |member: &Member| {
        let version = member.creature().structure().semantic_version.as_deref();
        let version = version.unwrap_or("unknown");
        let forward_only = is_forward_only(member);
        format!("{} (v{version}, forwardOnly={forward_only})", member.uuid())
    };
    Err(Error::Analysis(format!(
        "[Discovery {id}] discovery operation '{operation}' produced an invalid creature. \
         base={}, result={}. Error={cause}",
        describe(base),
        describe(made),
    )))
}

fn say_what_helped(replayed: &replay::Outcome, notes: &Notes) {
    let blue = |text: &str| notes.colours().paint(Style::Blue, text);
    let combinations = replayed.tried.iter().filter(|one| one.is_combination());
    let combinations = combinations.count();
    let counts = [
        ("singles", replayed.tried.len() - combinations),
        ("combos", combinations),
        ("pruned", replayed.archived),
        ("already-applied", replayed.already_applied),
        ("not-applicable", replayed.not_applicable),
    ];
    let mut parts = vec![format!("evaluated: {}", replayed.tried.len())];
    let counts = counts.into_iter().filter(|&(_, count)| count > 0);
    parts.extend(counts.map(|(name, count)| format!("{name}: {count}")));
    if replayed.timed_out {
        parts.push("(timed out)".to_owned());
    }
    let parts = parts.join(", ");

    let original = replayed.original.map_or(0.0, |original| original.score);
    let gain = |one: &Tried| to_fixed(one.score.score - original, 6);
    let Some(best) = replayed.best() else {
        notes.info(format!(
            "[Neat] Discovery replay: no improvement found ({parts})"
        ));
        return;
    };
    notes.info(format!(
        "[Neat] Discovery replay: {} improved score by {} ({parts})",
        blue(best.change_type()),
        gain(best),
    ));
    if notes.verbose() {
        notes.info("[Neat] Successful replay candidates:");
        for one in replayed
            .tried
            .iter()
            .filter(|one| one.score.score > original)
        {
            let kind = if one.is_combination() {
                "combo"
            } else {
                "single"
            };
            let description = one.description();
            notes.info(format!(
                "  - [{kind}] {}: {} (+{})",
                blue(one.change_type()),
                description.as_deref().or_else(|| one.key()).unwrap_or(""),
                gain(one),
            ));
        }
    }
}
