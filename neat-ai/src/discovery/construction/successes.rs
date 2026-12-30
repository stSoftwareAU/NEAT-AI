//! Putting together the candidates that did better than the creature they were
//! made from.

use std::cmp::Ordering;
use std::collections::HashSet;

use icu_collator::Collator;
use neat_core::{Creature, JsonObject};

use super::combined::every_group;
use super::describe::{Change, combination, is_removal};
use super::fields::{ends, object, text};
use super::workshop::{Built, Workshop, counted};

/// A candidate that did better.
#[derive(Debug, Clone, Copy)]
pub struct Success<'a> {
    /// What was changed.
    pub change: &'a JsonObject,
    /// By how much the score went up.
    pub score_delta: f64,
}

/// Which of `successes` are worth combining, the best first. Of those that
/// change the same thing, only the best is.
pub fn prune_successes(successes: &[Success]) -> Vec<usize> {
    let mut best: Vec<(String, usize)> = Vec::new();
    let mut others = Vec::new();
    for (at, success) in successes.iter().enumerate() {
        let Some(place) = changed_place(success.change) else {
            others.push(at);
            continue;
        };
        match best.iter_mut().find(|(known, _)| *known == place) {
            Some((_, known)) if success.score_delta > successes[*known].score_delta => *known = at,
            Some(_) => {}
            None => best.push((place, at)),
        }
    }

    let collator = Collator::try_new(Default::default(), Default::default())
        .expect("the root collation is compiled in");
    let mut kept: Vec<_> = best.into_iter().map(|(_, at)| at).chain(others).collect();
    kept.sort_by(|&a, &b| {
        let (a, b) = (&successes[a], &successes[b]);
        let words = |name| collator.compare(text(a.change, name), text(b.change, name));
        let gain = b.score_delta.partial_cmp(&a.score_delta);
        gain.unwrap_or(Ordering::Equal)
            .then_with(|| words("type"))
            .then_with(|| words("description"))
    });
    kept
}

/// The one place that `change` is about, when it is about one.
fn changed_place(change: &JsonObject) -> Option<String> {
    let change_type = text(change, "type");
    let link = |names: &[&str]| {
        let (from, to) = ends(names.iter().find_map(|name| object(change, name))?);
        Some(format!("{change_type}:{from}->{to}"))
    };
    let neuron = |kind: &str, name| {
        let uuid = text(object(change, name)?, "neuronUuid");
        Some(format!("{kind}:{uuid}"))
    };
    match change_type {
        "add-neurons" => link(&["neuronDetails", "neuronCandidate"]),
        "add-synapses" => link(&["synapseCandidate"]),
        "remove-synapse" => link(&["synapseDetails"]),
        "change-squash" => neuron("change-squash", "squashCandidate"),
        "remove-low-impact" => neuron("remove-neuron", "removalCandidate"),
        "remove-neuron" => neuron("remove-neuron", "harmfulNeuronCandidate"),
        _ => None,
    }
}

impl Workshop<'_> {
    /// Combinations of `successes`, which were all made from `base`: all of
    /// them, those that remove and those that do not, pairs and threes of the
    /// first, and all but one. A coordinated change is never combined.
    pub fn combine_successes(&mut self, base: &Creature, successes: &[Built]) -> Vec<Built> {
        let kind = |success: &'_ Built| text(&success.change, "type").to_string();
        let successes: Vec<_> = successes
            .iter()
            .filter(|success| kind(success) != "coordinated-structural")
            .collect();
        let count = successes.len();
        if count < 2 {
            return Vec::new();
        }

        let all: Vec<_> = (0..count).collect();
        let (removals, others): (Vec<_>, Vec<_>) = all
            .iter()
            .partition(|&&at| is_removal(&kind(successes[at])));
        let mut groups = vec![all.clone(), removals, others];
        groups.extend(every_group(count.min(10), 2));
        if count >= 4 {
            groups.extend(every_group(count.min(8), 3));
        }
        groups.extend(all.iter().map(|&left_out| {
            let kept = all.iter().copied().filter(|&at| at != left_out);
            kept.collect::<Vec<_>>()
        }));

        let mut seen = HashSet::new();
        groups.retain(|group| group.len() >= 2 && seen.insert(group.clone()));

        // Sorted, those that begin alike are next to each other.
        let mut order: Vec<_> = (0..groups.len()).collect();
        order.sort_by_key(|&at| &groups[at]);
        let mut steps = Vec::new();
        let mut built: Vec<_> = groups.iter().map(|_| None).collect();
        for at in order {
            built[at] = self.combine(base, &successes, &groups[at], &mut steps);
        }
        let built: Vec<_> = built.into_iter().flatten().collect();
        if !built.is_empty() {
            self.log.info(format!(
                "[DiscoveryCandidates] Generated {} from {count} successful singles",
                counted(built.len(), "combination candidate")
            ));
        }
        built
    }

    /// `base` with the changes of `group`, when at least two of them can be made.
    /// `steps` holds how the last group was put together: what this one begins
    /// with too is not made again, since a large creature takes long to change.
    fn combine(
        &mut self,
        base: &Creature,
        successes: &[&Built],
        group: &[usize],
        steps: &mut Vec<Step>,
    ) -> Option<Built> {
        let last = steps.iter().map(|step| step.member);
        let shared = last.zip(group).take_while(|(a, b)| a == *b).count();
        steps.truncate(shared);
        for &member in &group[shared..] {
            let made = |step: &&Step| step.creature.is_some();
            let creature = steps.iter().rfind(made).and_then(|s| s.creature.as_ref());
            let creature = self.transplant(creature.unwrap_or(base), successes[member], base);
            steps.push(Step { member, creature });
        }

        let made = steps
            .iter()
            .filter_map(|step| Some((step.member, step.creature.as_ref()?)));
        let (members, creatures): (Vec<_>, Vec<_>) = made.unzip();
        let mut types = Vec::new();
        for member in &members {
            let change_type = text(&successes[*member].change, "type");
            if !types.contains(&change_type) {
                types.push(change_type);
            }
        }
        let description = combination(&types, members.len());
        let creature = creatures.last().filter(|_| members.len() >= 2)?;
        Some(Change::new("combo-successful", description).made((*creature).clone()))
    }
}

/// One change of a combination: which success it is of, and the creature once it
/// is made, or `None` when it could not be.
struct Step {
    member: usize,
    creature: Option<Creature>,
}
