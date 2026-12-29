//! Several small steps that only help together.

use std::collections::HashMap;

use neat_core::prune_cleanup::cleanup_orphaned_neurons;
use neat_core::{
    Creature, CreatureExport, JsonObject, NeuronExport, SynapseType, Tags, compile_creature,
};

use super::fields::{ends, number, objects, text};
use super::removal::compensate;
use super::workshop::{
    Workshop, check, edit, first_output, joins, place, plain_synapse, reload, restructure, role,
};

/// What a removed synapse was, for one that takes its place.
type Removed = HashMap<(String, String), (Option<String>, Option<Tags>)>;

impl Workshop<'_> {
    /// `base` with every step of `plan` taken, in order. A step that names what
    /// is not there is passed over.
    pub fn apply_coordinated(
        &mut self,
        base: &Creature,
        plan: &JsonObject,
    ) -> Result<Creature, String> {
        let steps = objects(plan, "operations");
        if steps.is_empty() {
            return Ok(base.clone());
        }
        let mut creature = base.clone();
        let mut removed = Removed::new();
        for step in steps {
            match text(step, "type") {
                "addNeuron" => self.step_add_neuron(&mut creature, step),
                "removeNeuron" => self.step_remove_neuron(&mut creature, step, plan),
                "changeSquash" => change_neuron(&mut creature, step, |neuron| {
                    neuron.squash = Some(text(step, "squash").to_string());
                }),
                "setBias" => change_neuron(&mut creature, step, |neuron| {
                    let bias = number(step, "bias");
                    neuron.bias = self.log.clamp_bias(bias, "coordinated/setBias");
                }),
                "removeSynapse" => remove_synapse(&mut creature, step, &mut removed),
                "addSynapse" => self.step_add_synapse(&mut creature, step, &removed),
                "setWeight" => {
                    if let Some(at) = find_synapse(creature.structure(), step) {
                        let weight = number(step, "weight");
                        let weight = self.log.clamp_weight(weight, "coordinated/setWeight");
                        edit(&mut creature, |structure| {
                            structure.synapses[at].weight = weight;
                        });
                    }
                }
                other => return Err(format!("There is no operation called \"{other}\"")),
            }
        }

        let structure = creature.structure();
        let outputs = structure.neurons.iter();
        let outputs = outputs.filter(|n| n.neuron_type == "output").count();
        if outputs != structure.output {
            let wanted = structure.output;
            return Err(format!(
                "Cleaned creature is invalid (INVALID_STATE): Expected {wanted} output neurons found: {outputs}"
            ));
        }

        let cleaned = cleanup_orphaned_neurons(structure);
        let cleaned = cleaned.map_err(|cause| cause.to_string())?;
        restructure(&mut creature, cleaned.creature);
        if cleaned.removed > 0 {
            creature.clear_memetic();
        }
        let mut creature = reload(&creature, true)?;
        if check(&creature).is_err() {
            let forward_only = creature.structure().forward_only;
            let repaired = creature.repair(forward_only, self.random);
            repaired.map_err(|cause| cause.to_string())?;
            check(&creature).map_err(|failure| failure.message)?;
        }
        if let Err(cause) = compile_creature(creature.structure()) {
            self.log.warn(format!(
                "[DiscoveryCandidates] Took none of a coordinated-structural candidate's steps, \
                 because the creature they make cannot be computed: {cause}"
            ));
            return Ok(base.clone());
        }
        Ok(creature)
    }

    fn step_add_neuron(&mut self, creature: &mut Creature, step: &JsonObject) {
        let uuid = text(step, "neuronUuid");
        // The inputs are what they are.
        if place(creature.structure(), uuid).is_some_and(|at| at < creature.structure().input) {
            return;
        }
        let neuron_type = text(step, "neuronType").to_string();
        let squash = Some(text(step, "squash").to_string());
        let bias = self
            .log
            .clamp_bias(number(step, "bias"), "coordinated/addNeuron");
        edit(creature, |structure| {
            if let Some(neuron) = structure.neurons.iter_mut().find(|n| n.uuid == uuid) {
                (neuron.neuron_type, neuron.squash, neuron.bias) = (neuron_type, squash, bias);
                return;
            }
            let before = step
                .get("insertBeforeNeuronUuid")
                .and_then(|uuid| uuid.as_str());
            let place =
                before.and_then(|before| structure.neurons.iter().position(|n| n.uuid == before));
            // Going forwards only, a place that is not there cannot be guessed.
            if before.is_some() && place.is_none() && structure.forward_only {
                return;
            }
            let last = match neuron_type.as_str() {
                "hidden" => first_output(structure),
                _ => structure.neurons.len(),
            };
            let neuron = NeuronExport {
                id: None,
                neuron_type,
                uuid: uuid.to_string(),
                bias,
                squash,
                tags: None,
                frozen: None,
            };
            structure.neurons.insert(place.unwrap_or(last), neuron);
        });
    }

    fn step_remove_neuron(
        &mut self,
        creature: &mut Creature,
        step: &JsonObject,
        plan: &JsonObject,
    ) {
        let uuid = text(step, "neuronUuid");
        if !creature.structure().neurons.iter().any(|n| n.uuid == uuid) {
            return;
        }
        edit(creature, |structure| {
            let context = "coordinated/removeNeuron";
            compensate(&mut self.log, structure, uuid, f64::NAN, plan, context);
            structure.neurons.retain(|n| n.uuid != uuid);
            let mentions = |s: &neat_core::SynapseExport| s.from_uuid == uuid || s.to_uuid == uuid;
            structure.synapses.retain(|s| !mentions(s));
        });
    }

    fn step_add_synapse(&mut self, creature: &mut Creature, step: &JsonObject, removed: &Removed) {
        let (from, to) = ends(step);
        let structure = creature.structure();
        let (Some(source), Some(target)) = (place(structure, from), place(structure, to)) else {
            return;
        };
        // Nothing can lead to an input.
        if target < structure.input || (structure.forward_only && source >= target) {
            return;
        }
        let weight = self
            .log
            .clamp_weight(number(step, "weight"), "coordinated/addSynapse");
        if let Some(at) = find_synapse(structure, step) {
            edit(creature, |structure| {
                structure.synapses[at].weight = weight;
            });
            return;
        }
        let before = removed.get(&(from.to_string(), to.to_string()));
        let (synapse_type, tags) = before.cloned().unwrap_or_default();
        let mut synapse = plain_synapse(from, to, weight);
        synapse.synapse_type = synapse_type;
        let role = role(&synapse);
        edit(creature, |structure| structure.synapses.push(synapse));
        if let Some(tags) = tags {
            set_synapse_tags(creature, from, to, role, &tags);
        }
    }
}

fn change_neuron(
    creature: &mut Creature,
    step: &JsonObject,
    change: impl FnOnce(&mut NeuronExport),
) {
    let uuid = text(step, "neuronUuid");
    if !creature.structure().neurons.iter().any(|n| n.uuid == uuid) {
        return;
    }
    edit(creature, |structure| {
        let neuron = structure.neurons.iter_mut().find(|n| n.uuid == uuid);
        change(neuron.expect("it was just found"));
    });
}

fn remove_synapse(creature: &mut Creature, step: &JsonObject, removed: &mut Removed) {
    let Some(at) = find_synapse(creature.structure(), step) else {
        return;
    };
    let gone = creature.structure().synapses[at].clone();
    let (from, to) = (gone.from_uuid.as_str(), gone.to_uuid.as_str());
    let tags = creature.synapse_tags(from, to, role(&gone)).cloned();
    edit(creature, |structure| {
        structure.synapses.remove(at);
    });
    let pair = (gone.from_uuid, gone.to_uuid);
    removed.insert(pair, (gone.synapse_type, tags));
}

/// The synapse that `step` means. It names no role, so with several it means
/// the plain one.
fn find_synapse(structure: &CreatureExport, step: &JsonObject) -> Option<usize> {
    let (from, to) = ends(step);
    let all = structure.synapses.iter().enumerate();
    let mut matches = all.filter(|(_, s)| joins(s, from, to));
    let (first, _) = matches.next()?;
    let Some(second) = matches.next() else {
        return Some(first);
    };
    let plain = |at: usize| structure.synapses[at].synapse_type.is_none();
    let rest = std::iter::once(second).chain(matches).map(|(at, _)| at);
    std::iter::once(first).chain(rest).find(|&at| plain(at))
}

/// Gives a synapse the tags that another one had.
pub(super) fn set_synapse_tags(
    creature: &mut Creature,
    from: &str,
    to: &str,
    role: SynapseType,
    tags: &Tags,
) {
    if let Some(own) = creature.synapse_tags_mut(from, to, role) {
        *own = tags.clone();
    }
}

#[cfg(test)]
mod tests {
    use super::super::fields::{pairs, string};
    use super::*;
    use crate::discovery::log::{Level, Log};
    use neat_core::JsonValue;

    #[test]
    fn steps_that_make_what_cannot_be_computed_are_not_taken_and_the_log_says_so() {
        let base = Creature::from_json(
            r#"{"input":1,"output":1,
            "neurons":[{"uuid":"a","type":"hidden","bias":0.1,"squash":"IDENTITY"},
                {"uuid":"output-0","type":"output","bias":0,"squash":"IDENTITY"}],
            "synapses":[{"fromUUID":"input-0","toUUID":"a","weight":0.2},
                {"fromUUID":"a","toUUID":"output-0","weight":0.3}]}"#,
        )
        .expect("a creature");
        let mut shop = Workshop {
            id: "test",
            issues: None,
            new_uuid: &mut || unreachable!("no neuron is added"),
            random: &mut || unreachable!("nothing is repaired"),
            log: Log::default(),
        };
        let swap = pairs([
            ("type", string("changeSquash")),
            ("neuronUuid", string("a")),
            ("squash", string("NOPE")),
        ]);
        let plan = pairs([(
            "operations",
            JsonValue::Array(vec![JsonValue::Object(swap)]),
        )]);
        let same = shop.apply_coordinated(&base, &plan).expect("a creature");
        assert_eq!(same.structure().neurons, base.structure().neurons);
        assert_eq!(shop.log.lines.len(), 1);
        assert_eq!(shop.log.lines[0].level, Level::Warn);
        assert!(shop.log.lines[0].text.contains("cannot be computed"));
    }
}
