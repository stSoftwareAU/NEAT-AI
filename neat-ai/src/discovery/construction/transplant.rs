//! Making in one creature the change that was made in another.
//!
//! To try two improvements together, the difference between a candidate and the
//! creature that it was made from is applied to the creature so far.

use std::collections::{HashMap, HashSet};

use neat_core::{Creature, CreatureExport, NeuronExport, SynapseExport};

use super::coordinated::set_synapse_tags;
use super::fields::{object, text};
use super::workshop::{Built, Workshop, check, edit, first_output, place, reload, role};

type Key<'a> = (&'a str, &'a str, Option<&'a str>);

fn key(synapse: &SynapseExport) -> Key<'_> {
    let role = synapse.synapse_type.as_deref();
    (&synapse.from_uuid, &synapse.to_uuid, role)
}

fn keys(structure: &CreatureExport) -> HashSet<Key<'_>> {
    structure.synapses.iter().map(key).collect()
}

/// Whether both ends are there, and in order where that matters.
fn fits(structure: &CreatureExport, synapse: &SynapseExport) -> bool {
    let from = place(structure, &synapse.from_uuid);
    let to = place(structure, &synapse.to_uuid);
    from.zip(to)
        .is_some_and(|(from, to)| !structure.forward_only || from < to)
}

impl Workshop<'_> {
    /// `creature` with the change that turned `base` into `candidate`, or `None`
    /// when there is nothing to change or it cannot be done.
    pub(super) fn transplant(
        &mut self,
        creature: &Creature,
        candidate: &Built,
        base: &Creature,
    ) -> Option<Creature> {
        let change_type = text(&candidate.change, "type");
        let from = candidate.creature.structure();
        let built = match change_type {
            "add-synapses" => add_synapses(creature, &candidate.creature),
            "add-neurons" => add_neurons(creature, &candidate.creature),
            "change-squash" => change_squash(creature, candidate),
            "remove-synapse" => remove_synapse(creature, &candidate.creature, base),
            "remove-neuron" | "remove-low-impact" | "cache-informed-removal" => {
                remove_neurons(creature, &candidate.creature, base)
            }
            _ => {
                self.log.warn(format!(
                    "[DiscoveryCandidates] Unknown change type for combination: {change_type}"
                ));
                return None;
            }
        };
        debug_assert_eq!(from.input, creature.structure().input);
        let built = reload(&built?, true)
            .and_then(|creature| self.make_valid_combination(creature, change_type));
        self.or_not_combined(built, change_type)
    }

    /// What was built, or a line on why it could not be.
    pub(super) fn or_not_combined<T>(
        &mut self,
        built: Result<T, String>,
        change_type: &str,
    ) -> Option<T> {
        built
            .map_err(|cause| {
                self.log.warn(format!(
                    "[DiscoveryCandidates] Failed to apply {change_type} change during \
                     combination: {cause}"
                ));
            })
            .ok()
    }

    /// Checks a combination, and repairs it when it is broken.
    pub(super) fn make_valid_combination(
        &mut self,
        mut creature: Creature,
        change_type: &str,
    ) -> Result<Creature, String> {
        let Err(failure) = check(&creature) else {
            return Ok(creature);
        };
        self.log.warn(format!(
            "[DiscoveryCandidates] Validation failed for {change_type} change: {}. Calling fix(): \
             this is a bug in how the change is made",
            failure.message
        ));
        let forward_only = creature.structure().forward_only;
        creature
            .repair(forward_only, self.random)
            .map_err(|cause| cause.to_string())?;
        check(&creature).map_err(|failure| failure.message)?;
        Ok(creature)
    }
}

/// Copies `synapses` of `candidate`, with their tags.
fn graft(creature: &mut Creature, candidate: &Creature, synapses: &[&SynapseExport]) {
    edit(creature, |structure| {
        let copies = synapses.iter().map(|&synapse| synapse.clone());
        structure.synapses.extend(copies);
    });
    for synapse in synapses {
        let (from, to, role) = (&synapse.from_uuid, &synapse.to_uuid, role(synapse));
        if let Some(tags) = candidate.synapse_tags(from, to, role) {
            set_synapse_tags(creature, from, to, role, tags);
        }
    }
}

fn add_synapses(creature: &Creature, candidate: &Creature) -> Option<Creature> {
    let structure = creature.structure();
    let present = keys(structure);
    let new: Vec<_> = candidate
        .structure()
        .synapses
        .iter()
        .filter(|s| !present.contains(&key(s)) && fits(structure, s))
        .collect();
    if new.is_empty() {
        return None;
    }
    let mut creature = creature.clone();
    graft(&mut creature, candidate, &new);
    Some(creature)
}

/// Each new neuron goes before the neuron that it stands before in `candidate`,
/// or before the outputs when that one is not there.
fn add_neurons(creature: &Creature, candidate: &Creature) -> Option<Creature> {
    let present: HashSet<_> = uuids(&creature.structure().neurons).collect();
    let is_new = |n: &NeuronExport| n.neuron_type == "hidden" && !present.contains(n.uuid.as_str());
    let source = candidate.structure();
    let mut before: HashMap<&str, Vec<&NeuronExport>> = HashMap::new();
    let mut waiting = Vec::new();
    for neuron in &source.neurons {
        if is_new(neuron) {
            waiting.push(neuron);
        } else if !waiting.is_empty() {
            before.insert(&neuron.uuid, std::mem::take(&mut waiting));
        }
    }
    let new: HashSet<_> = uuids(source.neurons.iter().filter(|n| is_new(n))).collect();
    if new.is_empty() {
        return None;
    }

    let mut grown = creature.clone();
    edit(&mut grown, |structure| {
        let mut neurons = Vec::with_capacity(structure.neurons.len() + new.len());
        for neuron in std::mem::take(&mut structure.neurons) {
            let here = before.remove(neuron.uuid.as_str()).unwrap_or_default();
            neurons.extend(here.into_iter().cloned());
            neurons.push(neuron);
        }
        structure.neurons = neurons;
        let placed: HashSet<_> = uuids(&structure.neurons).map(str::to_string).collect();
        let homeless = source.neurons.iter();
        let homeless = homeless.filter(|n| is_new(n) && !placed.contains(&n.uuid));
        let homeless: Vec<_> = homeless.cloned().collect();
        let at = first_output(structure);
        structure.neurons.splice(at..at, homeless);
    });
    for &uuid in &new {
        if let (Some(tags), Some(own)) = (candidate.neuron_tags(uuid), grown.neuron_tags_mut(uuid))
        {
            *own = tags.clone();
        }
    }
    let structure = grown.structure();
    let touches =
        |s: &SynapseExport| new.contains(s.from_uuid.as_str()) || new.contains(s.to_uuid.as_str());
    let synapses = source.synapses.iter();
    let synapses: Vec<_> = synapses
        .filter(|s| touches(s) && fits(structure, s))
        .collect();
    graft(&mut grown, candidate, &synapses);
    Some(grown)
}

fn uuids<'a>(neurons: impl IntoIterator<Item = &'a NeuronExport>) -> impl Iterator<Item = &'a str> {
    neurons.into_iter().map(|n| n.uuid.as_str())
}

fn change_squash(creature: &Creature, candidate: &Built) -> Option<Creature> {
    let proposal = object(&candidate.change, "squashCandidate");
    let named = proposal.map(|named| (text(named, "neuronUuid"), text(named, "squash")));
    let named = named.filter(|(uuid, squash)| !uuid.is_empty() && !squash.is_empty());
    let wanted: HashMap<&str, Option<&str>> = match named {
        Some((uuid, squash)) => HashMap::from([(uuid, Some(squash))]),
        None => {
            let neurons = candidate.creature.structure().neurons.iter();
            let squashes = neurons.map(|n| (n.uuid.as_str(), n.squash.as_deref()));
            squashes.collect()
        }
    };
    let mut changed = false;
    let mut creature = creature.clone();
    edit(&mut creature, |structure| {
        for neuron in &mut structure.neurons {
            if let Some(&squash) = wanted.get(neuron.uuid.as_str())
                && squash != neuron.squash.as_deref()
            {
                neuron.squash = squash.map(str::to_string);
                changed = true;
            }
        }
    });
    changed.then_some(creature)
}

fn remove_synapse(creature: &Creature, candidate: &Creature, base: &Creature) -> Option<Creature> {
    let structure = creature.structure();
    let (before, after) = (keys(base.structure()), keys(candidate.structure()));
    let present = keys(structure);
    let gone: HashSet<_> = before.difference(&after).collect();
    let new = candidate.structure().synapses.iter().filter(|s| {
        let key = key(s);
        !before.contains(&key) && !present.contains(&key) && fits(structure, s)
    });
    let new: Vec<_> = new.collect();
    if gone.is_empty() && new.is_empty() {
        return None;
    }
    let mut creature = creature.clone();
    edit(&mut creature, |structure| {
        structure.synapses.retain(|s| !gone.contains(&key(s)));
    });
    graft(&mut creature, candidate, &new);
    Some(creature)
}

fn remove_neurons(creature: &Creature, candidate: &Creature, base: &Creature) -> Option<Creature> {
    let (before, after) = (base.structure(), candidate.structure());
    let kept: HashSet<_> = uuids(&after.neurons).collect();
    let hidden = before.neurons.iter().filter(|n| n.neuron_type == "hidden");
    let gone: HashSet<_> = uuids(hidden).filter(|uuid| !kept.contains(uuid)).collect();
    let (had, present) = (keys(before), keys(creature.structure()));

    let mentions = |s: &SynapseExport| {
        gone.contains(s.from_uuid.as_str()) || gone.contains(s.to_uuid.as_str())
    };
    let mut remaining = creature.structure().clone();
    remaining
        .neurons
        .retain(|n| !gone.contains(n.uuid.as_str()));
    remaining.synapses.retain(|s| !mentions(s));
    // Here alone, what is remembered of the rest stays.
    let mut reduced = creature.clone();
    reduced.replace_structure(remaining);
    let structure = reduced.structure();
    let new = after.synapses.iter().filter(|s| {
        let key = key(s);
        !had.contains(&key) && !present.contains(&key) && fits(structure, s)
    });
    let new: Vec<_> = new.collect();
    let mut rewrote = false;
    edit(&mut reduced, |structure| {
        rewrote = rewrite_survivors(structure, after, before);
    });
    if gone.is_empty() && new.is_empty() && !rewrote {
        return None;
    }
    graft(&mut reduced, candidate, &new);
    Some(reduced)
}

/// Makes up for what is gone, as `after` did for `before`. A bias or a weight
/// moves by as much, since `structure` may have its own. A neuron that became
/// another kind takes everything, with the weights that lead from it.
fn rewrite_survivors(
    structure: &mut CreatureExport,
    after: &CreatureExport,
    before: &CreatureExport,
) -> bool {
    fn by_uuid(structure: &CreatureExport) -> HashMap<&str, &NeuronExport> {
        let neurons = structure.neurons.iter();
        neurons.map(|n| (n.uuid.as_str(), n)).collect()
    }
    fn weights(structure: &CreatureExport) -> HashMap<Key<'_>, f64> {
        let synapses = structure.synapses.iter();
        synapses.map(|s| (key(s), s.weight)).collect()
    }

    let mut rewrote = false;
    let mut replaced = HashSet::new();
    let (old, new) = (by_uuid(before), by_uuid(after));
    for neuron in &mut structure.neurons {
        let uuid = neuron.uuid.as_str();
        let (Some(old), Some(new)) = (old.get(uuid), new.get(uuid)) else {
            continue;
        };
        if new.neuron_type != old.neuron_type {
            replaced.insert(neuron.uuid.clone());
            neuron.neuron_type.clone_from(&new.neuron_type);
            neuron.bias = new.bias;
            neuron.squash.clone_from(&new.squash);
            rewrote = true;
            continue;
        }
        if new.bias != old.bias {
            neuron.bias += new.bias - old.bias;
            rewrote = true;
        }
        if new.squash != old.squash {
            neuron.squash.clone_from(&new.squash);
            rewrote = true;
        }
    }
    let (old, new) = (weights(before), weights(after));
    for synapse in &mut structure.synapses {
        let key = key(synapse);
        let (Some(old), Some(new)) = (old.get(&key), new.get(&key)) else {
            continue;
        };
        if new != old {
            if replaced.contains(&synapse.from_uuid) {
                synapse.weight = *new;
            } else {
                synapse.weight += new - old;
            }
            rewrote = true;
        }
    }
    rewrote
}

#[cfg(test)]
mod tests {
    use super::super::describe::Change;
    use super::*;
    use crate::discovery::log::Log;

    const INPUTS: usize = 3;

    /// A creature that goes forwards only: neurons as `(uuid, type, bias)` with
    /// the output after them, and synapses as `(from, to, weight)`.
    fn creature(neurons: &[(&str, &str, f64)], synapses: &[(&str, &str, f64)]) -> Creature {
        let output = [("output-0", "output", 0.0)];
        let neurons = neurons.iter().chain(&output).map(|(uuid, kind, bias)| {
            let squash = if *kind == "constant" {
                ""
            } else {
                r#","squash":"IDENTITY""#
            };
            format!(r#"{{"uuid":"{uuid}","type":"{kind}","bias":{bias}{squash}}}"#)
        });
        let synapses = synapses.iter().map(|(from, to, weight)| {
            format!(r#"{{"fromUUID":"{from}","toUUID":"{to}","weight":{weight}}}"#)
        });
        let neurons = neurons.collect::<Vec<_>>().join(",");
        let synapses = synapses.collect::<Vec<_>>().join(",");
        let file = format!(
            r#"{{"input":{INPUTS},"output":1,"forwardOnly":true,"neurons":[{neurons}],"synapses":[{synapses}]}}"#
        );
        Creature::from_json(&file).expect("a creature")
    }

    /// `a` leads to `b`, which leads to the output, as `c` does.
    fn base() -> Creature {
        creature(
            &[
                ("a", "hidden", 0.1),
                ("b", "hidden", 0.2),
                ("c", "hidden", 0.3),
            ],
            &[
                ("input-0", "a", 0.4),
                ("a", "b", 0.5),
                ("b", "output-0", 0.6),
                ("input-1", "c", 0.7),
                ("c", "output-0", 0.8),
            ],
        )
    }

    /// `to` with the change that turned `base` into `candidate`, and the log.
    fn transplant(
        to: &Creature,
        change_type: &str,
        candidate: Creature,
        base: &Creature,
    ) -> (Option<Creature>, Log) {
        let candidate = Change::new(change_type, "").made(candidate);
        let mut workshop = Workshop {
            id: "test",
            issues: None,
            new_uuid: &mut || unreachable!("no neuron is new here"),
            random: &mut || unreachable!("nothing is repaired here"),
            log: Log::default(),
        };
        let made = workshop.transplant(to, &candidate, base);
        (made, workshop.log)
    }

    /// [`transplant`], where it must work and need no repair.
    fn transplanted(
        to: &Creature,
        change_type: &str,
        candidate: Creature,
        base: &Creature,
    ) -> Creature {
        let (made, log) = transplant(to, change_type, candidate, base);
        assert_eq!(log, Log::default());
        made.expect("the change can be made")
    }

    fn weight(creature: &Creature, from: &str, to: &str) -> Option<f64> {
        let synapses = &creature.structure().synapses;
        let found = synapses
            .iter()
            .find(|s| s.from_uuid == from && s.to_uuid == to);
        found.map(|s| s.weight)
    }

    fn bias(creature: &Creature, uuid: &str) -> f64 {
        let neurons = &creature.structure().neurons;
        neurons
            .iter()
            .find(|n| n.uuid == uuid)
            .expect("it is there")
            .bias
    }

    fn with(mut creature: Creature, change: impl FnOnce(&mut CreatureExport)) -> Creature {
        edit(&mut creature, change);
        creature
    }

    fn added(from: &str, to: &str) -> SynapseExport {
        super::super::workshop::plain_synapse(from, to, 0.25)
    }

    #[test]
    fn a_new_synapse_goes_along_unless_it_leads_backwards() {
        let base = base();
        let candidate = with(base.clone(), |c| {
            c.synapses.extend([added("input-2", "c"), added("c", "a")]);
        });
        let made = transplanted(&base, "add-synapses", candidate, &base);
        assert_eq!(weight(&made, "input-2", "c"), Some(0.25));
        assert_eq!(weight(&made, "c", "a"), None);

        let backwards = with(base.clone(), |c| c.synapses.push(added("output-0", "c")));
        let (made, log) = transplant(&base, "add-synapses", backwards, &base);
        assert!(made.is_none());
        assert_eq!(log, Log::default());
    }

    #[test]
    fn a_new_neuron_stands_where_the_candidate_has_it() {
        let base = base();
        let candidate = with(base.clone(), |c| {
            let mut neuron = c.neurons[0].clone();
            neuron.uuid = "new".to_string();
            c.neurons.insert(2, neuron);
            c.synapses
                .extend([added("a", "new"), added("new", "c"), added("new", "b")]);
        });
        let made = transplanted(&base, "add-neurons", candidate, &base);
        let names: Vec<_> = uuids(&made.structure().neurons).collect();
        assert_eq!(names, ["a", "b", "new", "c", "output-0"]);
        assert_eq!(weight(&made, "a", "new"), Some(0.25));
        assert_eq!(weight(&made, "new", "c"), Some(0.25));
        assert_eq!(weight(&made, "new", "b"), None);
    }

    #[test]
    fn a_squash_changes_and_nothing_else() {
        let base = base();
        let candidate = with(base.clone(), |c| {
            c.neurons[2].squash = Some("TANH".to_string());
        });
        let made = transplanted(&base, "change-squash", candidate.clone(), &base);
        assert_eq!(made.structure(), candidate.structure());
        let (made, _) = transplant(&candidate, "change-squash", candidate.clone(), &base);
        assert!(made.is_none(), "it has that squash already");
    }

    #[test]
    fn a_synapse_that_went_goes() {
        let base = with(base(), |c| c.synapses.push(added("input-2", "c")));
        let candidate = with(base.clone(), |c| {
            c.synapses.retain(|s| s.from_uuid != "input-2");
        });
        let made = transplanted(&base, "remove-synapse", candidate.clone(), &base);
        assert_eq!(made.structure(), candidate.structure());
        let (made, _) = transplant(&base, "remove-synapse", base.clone(), &base);
        assert!(made.is_none(), "nothing went");
    }

    /// Issue #3975: with `a` gone nothing leads to `b`, which becomes a constant
    /// with another weight. That must go along, or `b` needs a repair.
    #[test]
    fn a_removal_takes_along_what_became_of_the_neurons_that_stay() {
        let candidate = creature(
            &[("b", "constant", 1.0), ("c", "hidden", 0.3)],
            &[
                ("b", "output-0", 0.12),
                ("input-1", "c", 0.7),
                ("c", "output-0", 0.8),
            ],
        );
        let made = transplanted(&base(), "remove-low-impact", candidate.clone(), &base());
        assert_eq!(made.structure().neurons, candidate.structure().neurons);
        assert_eq!(weight(&made, "b", "output-0"), Some(0.12));

        // What was changed before, and the removal did not touch, stays.
        let edited = with(base(), |c| c.neurons[2].bias = 0.9);
        let made = transplanted(&edited, "remove-low-impact", candidate, &base());
        assert_eq!(bias(&made, "c"), 0.9);
    }

    #[test]
    fn two_removals_both_make_up_for_what_is_gone() {
        let synapses = |gone: &str| {
            let all = [
                ("input-0", "a", 0.5),
                ("input-1", "b", 0.5),
                ("input-2", "c", 0.5),
                ("a", "c", 2.0),
                ("b", "c", 4.0),
                ("c", "output-0", 0.5),
            ];
            let kept = all
                .into_iter()
                .filter(|(from, to, _)| *from != gone && *to != gone);
            kept.collect::<Vec<_>>()
        };
        let (a, b) = (("a", "hidden", 0.1), ("b", "hidden", 0.2));
        let base = creature(&[a, b, ("c", "hidden", 1.0)], &synapses(""));
        let without_a = creature(&[b, ("c", "hidden", 3.0)], &synapses("a"));
        let without_b = creature(&[a, ("c", "hidden", 5.0)], &synapses("b"));

        let first = transplanted(&base, "remove-neuron", without_a, &base);
        let second = transplanted(&first, "remove-neuron", without_b, &base);
        assert_eq!(bias(&second, "c"), 1.0 + 2.0 + 4.0);
        assert_eq!(second.structure().neurons.len(), 2);
    }

    #[test]
    fn an_unknown_change_is_not_made() {
        let (made, log) = transplant(&base(), "polish", base(), &base());
        assert!(made.is_none());
        assert_eq!(
            log.lines[0].text,
            "[DiscoveryCandidates] Unknown change type for combination: polish"
        );
    }
}
