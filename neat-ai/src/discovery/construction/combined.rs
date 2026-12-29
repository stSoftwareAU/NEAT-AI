//! Proposals of several kinds in one creature.

use neat_core::{Creature, JsonObject, JsonValue};

use super::candidates::{Discovery, gain};
use super::describe::{Change, short_id};
use super::fields::{pairs, string};
use super::removal::{Reason, remove_every_synapse};
use super::seeded_random::SeededRandom;
use super::workshop::{Built, Workshop, counted, place};
use crate::discovery::success_cache::Removal;

/// The proposal that should gain the most. The first of equals wins.
fn best<'a>(proposals: &[&'a JsonObject]) -> Vec<&'a JsonObject> {
    let gain = |proposal| gain(proposal).unwrap_or(f64::NEG_INFINITY);
    let best = proposals.iter().copied().reduce(|best, proposal| {
        if gain(proposal) > gain(best) {
            proposal
        } else {
            best
        }
    });
    best.into_iter().collect()
}

impl Workshop<'_> {
    /// All that works by itself in one creature, and the best of each kind that
    /// was proposed in another.
    pub(super) fn everything(
        &mut self,
        base: &Creature,
        proposed: &Discovery,
        works: &Discovery,
    ) -> Vec<Built> {
        let best = Discovery {
            neurons: best(&proposed.neurons),
            synapses: best(&proposed.synapses),
            squashes: best(&proposed.squashes),
            harmful_neurons: proposed.harmful_neurons.iter().copied().take(1).collect(),
            ..proposed.clone()
        };
        let all = "🏗️ Combined all discovery changes";
        let all = self.together(base, works, "combo-all", all);
        let first = "⭐ Combined best discovery changes";
        let best = self.together(base, &best, "combo-best-of-category", first);
        all.into_iter().chain(best).collect()
    }

    /// `selection` in one creature, but for the neurons of low impact and the
    /// plans, when at least two kinds are in it and work.
    fn together(
        &mut self,
        base: &Creature,
        selection: &Discovery,
        change_type: &str,
        description: &str,
    ) -> Option<Built> {
        let lists = [
            ("add-neurons", &selection.neurons),
            ("add-synapses", &selection.synapses),
            ("change-squash", &selection.squashes),
            ("remove-neuron", &selection.harmful_neurons),
        ];
        let kinds = lists.iter().filter(|(_, list)| !list.is_empty()).count();
        if kinds + usize::from(selection.harmful_synapse.is_some()) < 2 {
            return None;
        }

        let mut creature = base.clone();
        let mut done = Vec::new();
        for (kind, list) in lists {
            let next = match (kind, list.first()) {
                (_, None) => None,
                ("add-neurons", _) => self.add_neurons(&creature, list),
                ("add-synapses", _) => self.add_synapses(&creature, list),
                ("change-squash", _) => self.change_squash(&creature, list),
                (_, Some(worst)) => self.remove_neuron(&creature, worst, Reason::Harmful),
            };
            if let Some(next) = next {
                creature = next;
                done.push(format!("{kind}: {}", list.len()));
            }
        }
        if let Some(harmful) = selection.harmful_synapse {
            let next = remove_every_synapse(self, &creature, harmful);
            if let Some(next) = self.or_not_combined(next, "remove-synapse").flatten() {
                creature = next;
                done.push("remove-synapse".to_string());
            }
        }
        if done.len() < 2 {
            return None;
        }
        let description = format!("{description} ({})", done.join(", "));
        Some(Change::new(change_type, description).made(creature))
    }

    /// Removes two or three of the neurons that others did better without. The
    /// same creature and `removals` always lead to the same choices.
    pub(super) fn remove_as_before(&mut self, base: &Creature, removals: &[Removal]) -> Vec<Built> {
        let mut here: Vec<_> = removals
            .iter()
            .filter(|removal| place(base.structure(), &removal.neuron_uuid).is_some())
            .collect();
        if here.len() == 1 {
            self.log.info(
                "[CacheInformedRemoval] Only 1 cached removal neuron exists in creature; need at \
                 least 2 for combinations",
            );
        }
        here.sort_by(|a, b| b.score_delta.total_cmp(&a.score_delta));

        let mut random = SeededRandom::new(1731);
        let mut built = Vec::new();
        for (size, most) in [(2, 10), (3, 6)] {
            for group in groups(here.len(), size, most, &mut random) {
                let uuids: Vec<_> = group
                    .iter()
                    .map(|&at| here[at].neuron_uuid.as_str())
                    .collect();
                built.extend(self.remove_group(base, &uuids));
            }
        }
        if !built.is_empty() {
            self.log.info(format!(
                "[CacheInformedRemoval] Built {} from {} historically successful removals",
                counted(built.len(), "cache-informed removal candidate"),
                here.len()
            ));
        }
        built
    }

    fn remove_group(&mut self, base: &Creature, uuids: &[&str]) -> Option<Built> {
        let id = std::mem::replace(&mut self.id, "cache-informed");
        let mut creature = base.clone();
        let mut removed = Vec::new();
        for &uuid in uuids {
            if place(creature.structure(), uuid).is_none() {
                continue;
            }
            let proposal = pairs([
                ("neuronUuid", string(uuid)),
                ("totalError", JsonValue::Number(0.0)),
                ("impact", JsonValue::Number(0.0)),
                ("reason", string("cache-informed-removal")),
            ]);
            if let Some(next) = self.remove_neuron(&creature, &proposal, Reason::LowImpact) {
                creature = next;
                removed.push(short_id(uuid));
            }
        }
        self.id = id;
        if removed.len() < 2 {
            return None;
        }
        let description = format!(
            "🗂️ Removed {} neurons (cache-informed: {})",
            removed.len(),
            removed.join(", ")
        );
        Some(Change::new("cache-informed-removal", description).made(creature))
    }
}

/// Every group of `size` out of `count`, or `most` of them at random when there
/// are more.
fn groups(count: usize, size: usize, most: usize, random: &mut SeededRandom) -> Vec<Vec<usize>> {
    let ways = (0..size).fold(1, |ways, at| ways * count.saturating_sub(at) / (at + 1));
    if ways <= most {
        return every_group(count, size);
    }
    let mut picked = Vec::new();
    for _ in 0..most * 3 {
        if picked.len() == most {
            break;
        }
        let group = random.pick(count, size);
        if !picked.contains(&group) {
            picked.push(group);
        }
    }
    picked
}

/// Every group of `size` out of `count`, in order.
pub(super) fn every_group(count: usize, size: usize) -> Vec<Vec<usize>> {
    let mut groups = vec![Vec::new()];
    for _ in 0..size {
        let longer = |group: Vec<usize>| {
            let next = group.last().map_or(0, |last| last + 1);
            (next..count).map(move |at| [group.as_slice(), &[at]].concat())
        };
        groups = groups.into_iter().flat_map(longer).collect();
    }
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_few_groups_are_all_made_in_order() {
        let mut random = SeededRandom::new(1731);
        assert_eq!(groups(1, 2, 10, &mut random), Vec::<Vec<usize>>::new());
        assert_eq!(
            groups(3, 2, 10, &mut random),
            [[0, 1], [0, 2], [1, 2]].map(|group| group.to_vec())
        );
        assert_eq!(groups(5, 2, 10, &mut random).len(), 10);
    }

    #[test]
    fn of_many_groups_a_few_different_ones_are_picked() {
        let mut random = SeededRandom::new(1731);
        let picked = groups(100_000, 3, 6, &mut random);
        assert_eq!(picked.len(), 6);
        assert!(picked.iter().all(|group| group.len() == 3));
    }
}
