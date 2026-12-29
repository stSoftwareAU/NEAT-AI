//! Adding synapses and neurons, and changing squashes.

use std::collections::HashSet;

use neat_core::{Creature, JsonObject, JsonValue, NeuronExport, SynapseType, parse_squash_name};

use super::fields::{comment, ends, list, number, pairs, string, text};
use super::issues::report_misplaced;
use super::workshop::{
    Workshop, check, edit, first_output, joins, listens, neuron, place, plain_synapse, reload,
    same_network,
};
use crate::js_text::number as js;

const PLAIN: SynapseType = SynapseType::Standard;

impl Workshop<'_> {
    /// `base` with the proposed synapses. One that cannot be added is left out,
    /// and `None` means that nothing changed.
    pub fn add_synapses(&mut self, base: &Creature, proposals: &[&JsonObject]) -> Option<Creature> {
        if proposals.is_empty() {
            return None;
        }
        let id = self.id;
        let mut creature = base.clone();
        let mut applied = Vec::new();
        for &proposal in proposals {
            let (from, to) = ends(proposal);
            if let Some(refusal) = refuse_synapse(&creature, from, to) {
                self.log.warn(format!("[Discovery {id}] {refusal}"));
                continue;
            }
            let weight = self
                .log
                .clamp_weight(number(proposal, "weight"), "addHelpfulSynapses");
            if let Err(refusal) = creature.connect(from, to, PLAIN, weight) {
                self.log
                    .warn(format!("[Discovery {id}] {}", refusal.message));
                continue;
            }
            let tags = creature
                .synapse_tags_mut(from, to, PLAIN)
                .expect("the synapse was just added");
            tags.set("discovered", "synapse");
            tags.set("discovery", "beneficial");
            tags.set("discoveryID", id);
            if let Some(comment) = comment(proposal) {
                tags.set("discovery-comment", comment);
            }
            applied.push(proposal);
        }
        let Some(&first) = applied.first() else {
            self.log.warn(format!(
                "[Discovery {id}] No synapses could be added from {} candidates",
                proposals.len()
            ));
            return None;
        };
        let (from, to) = ends(first);
        let summary = match applied.len() {
            1 => format!("🕵🏻‍♂️ Added helpful synapse {from} -> {to}"),
            count => format!("🕵🏻‍♂️ Added {count} helpful synapses (eg {from} -> {to})"),
        };
        self.finish_growth(base, creature, "add-synapses", &applied, &summary)
    }

    /// `base` with the proposed neurons, each between the two that it names. One
    /// that cannot be added is left out, and `None` means that nothing changed.
    pub fn add_neurons(&mut self, base: &Creature, proposals: &[&JsonObject]) -> Option<Creature> {
        if proposals.is_empty() {
            return None;
        }
        let id = self.id;
        let mut creature = base.clone();
        let mut applied = Vec::new();
        let mut seen = HashSet::new();
        for &proposal in proposals {
            if seen.insert(ends(proposal))
                && self.knows(text(proposal, "squash"))
                && self.fits(&creature, base, proposal)
                && self.add_neuron(&mut creature, proposal)
            {
                applied.push(proposal);
            }
        }
        let Some(&first) = applied.first() else {
            self.log.warn(format!(
                "[Discovery {id}] No neurons could be added from {} candidates",
                proposals.len()
            ));
            return None;
        };
        let (from, to) = ends(first);
        let summary = match applied.len() {
            1 => format!("🕵🏻‍♂️ Added discovery neuron linking {from} -> {to}"),
            count => format!("🕵🏻‍♂️ Added {count} discovery neurons (eg {from} -> {to})"),
        };
        let creature = self.or_left_out(reload(&creature, false), "add-neurons")?;
        self.finish_growth(base, creature, "add-neurons", &applied, &summary)
    }

    /// Whether a neuron can use `squash`. Error analysis should not have
    /// proposed one that no creature can run, so that is reported.
    fn knows(&mut self, squash: &str) -> bool {
        let known = parse_squash_name(squash);
        if let Err(unknown) = &known {
            let id = self.id;
            self.log.warn(format!("[Discovery {id}] {unknown}"));
        }
        known.is_ok()
    }

    /// Whether a neuron can stand between the two that `proposal` names. Error
    /// analysis should not have proposed one in the wrong order, so that is
    /// reported.
    fn fits(&mut self, creature: &Creature, base: &Creature, proposal: &JsonObject) -> bool {
        let structure = creature.structure();
        let (from, to) = ends(proposal);
        let (Some(source), Some(target)) = (place(structure, from), place(structure, to)) else {
            return false;
        };
        if !neuron(structure, to).is_some_and(listens) {
            return false;
        }
        // Only a creature that must run forwards minds where an output stands.
        let inputs = structure.input;
        let hidden = neuron(structure, from).is_some_and(|n| n.neuron_type != "output");
        let details = |fields: [(&str, JsonValue); 6]| JsonValue::Object(pairs(fields));
        let id = self.id;
        if hidden && source >= target {
            let (source, target) = (source - inputs, target - inputs);
            let reason = format!(
                "from neuron must be before target neuron (fromIndex={source}, targetIndex={target})"
            );
            self.log.warn(format!(
                "[Discovery {id}] addHelpfulNeurons: Skipping candidate {from} -> {to}: {reason}"
            ));
            let order = structure.neurons.iter().map(|n| {
                JsonValue::Object(pairs([
                    ("uuid", string(&n.uuid)),
                    ("type", string(&n.neuron_type)),
                ]))
            });
            let mut fields = pairs([
                ("message", string(&reason)),
                ("fromNeuronUuid", string(from)),
                ("toNeuronUuid", string(to)),
                ("fromIndex", JsonValue::Number(source as f64)),
                ("targetIndex", JsonValue::Number(target as f64)),
                ("candidate", JsonValue::Object(proposal.clone())),
            ]);
            fields.insert("neuronOrder", JsonValue::Array(order.collect()));
            let lines = [
                format!("Message: {reason}"),
                format!("fromIndex: {source}"),
                format!("targetIndex: {target}"),
            ];
            let fields = JsonValue::Object(fields);
            report_misplaced(self, base, "add-neurons", "ordering", fields, &lines);
            return false;
        }
        if structure.forward_only && source >= target {
            let places = format!("(fromIdx={source}, toIdx={target})");
            self.log.warn(format!(
                "[Discovery {id}] addHelpfulNeurons: Skipping candidate {from} -> {to}: \
                 violates forward-only constraint {places}"
            ));
            let reason = format!("Forward-only constraint violated {places}");
            let fields = details([
                ("message", string(&reason)),
                ("fromNeuronUuid", string(from)),
                ("toNeuronUuid", string(to)),
                ("fromIdx", JsonValue::Number(source as f64)),
                ("toIdx", JsonValue::Number(target as f64)),
                ("candidate", JsonValue::Object(proposal.clone())),
            ]);
            let lines = [format!("Message: {reason}")];
            report_misplaced(self, base, "add-neurons", "forward-only", fields, &lines);
            return false;
        }
        true
    }

    /// Adds the neuron just before its target, or before the outputs when its
    /// target is one, and answers whether it could stay there.
    fn add_neuron(&mut self, creature: &mut Creature, proposal: &JsonObject) -> bool {
        let id = self.id;
        let (from, to) = ends(proposal);
        let squash = text(proposal, "squash");
        let numbers = ["bias", "incomingWeight", "outgoingWeight"];
        let [bias, incoming, outgoing] = numbers.map(|name| number(proposal, name));
        if ![bias, incoming, outgoing].iter().all(|n| n.is_finite()) {
            self.log.warn(format!(
                "[Discovery {id}] addHelpfulNeurons: Skipping candidate {from} -> {to}: \
                 its bias and weights must be finite"
            ));
            return false;
        }

        let structure = creature.structure();
        let mut uuid = (self.new_uuid)();
        while neuron(structure, &uuid).is_some() {
            uuid = (self.new_uuid)();
        }
        let bias_held = self.log.clamp_bias(bias, "addHelpfulNeurons");
        let weights = [(incoming, "incoming"), (outgoing, "outgoing")].map(|(weight, side)| {
            let place = format!("addHelpfulNeurons/{side}");
            self.log.clamp_weight(weight, &place)
        });
        let target = place(structure, to).map_or(0, |at| at - structure.input);
        let at = target.min(first_output(structure));
        let new = structure.input + at;
        if structure.forward_only
            && let Some(source) = place(structure, from).filter(|&source| source >= new)
        {
            self.log.warn(format!(
                "[Discovery {id}] addHelpfulNeurons: Removing inserted neuron {uuid}: position \
                 violates forward-only (from={}, new={new}, to={})",
                source + 1,
                structure.input + target + 1
            ));
            return false;
        }

        edit(creature, |structure| {
            let new = NeuronExport {
                id: None,
                neuron_type: "hidden".to_string(),
                uuid: uuid.clone(),
                bias: bias_held,
                squash: Some(squash.to_string()),
                tags: None,
                frozen: None,
            };
            structure.neurons.insert(at, new);
            let [incoming, outgoing] = weights;
            structure.synapses.extend([
                plain_synapse(from, &uuid, incoming),
                plain_synapse(&uuid, to, outgoing),
            ]);
        });
        let comment = comment(proposal);
        let tags = creature.neuron_tags_mut(&uuid).expect("it was just added");
        tags.set("discovered", squash);
        if let Some(comment) = comment {
            tags.set("discovery-comment", comment);
        }
        tags.set("discovery-bias", &js(bias));
        tags.set("discovery-incoming-weight", &js(incoming));
        tags.set("discovery-outgoing-weight", &js(outgoing));
        for (from, to) in [(from, uuid.as_str()), (uuid.as_str(), to)] {
            let tags = creature
                .synapse_tags_mut(from, to, PLAIN)
                .expect("it was just added");
            tags.set("discoveryID", id);
            tags.set("discovery", "beneficial");
            if let Some(comment) = comment {
                tags.set("discovery-comment", comment);
            }
        }
        true
    }

    /// `base` with the proposed squashes. One for a neuron that has none is left
    /// out, and `None` means that nothing changed.
    pub fn change_squash(
        &mut self,
        base: &Creature,
        proposals: &[&JsonObject],
    ) -> Option<Creature> {
        if proposals.is_empty() {
            return None;
        }
        let id = self.id;
        let mut creature = base.clone();
        let mut applied = Vec::new();
        for &proposal in proposals {
            let uuid = text(proposal, "neuronUuid");
            let squash = text(proposal, "squash");
            if !neuron(creature.structure(), uuid).is_some_and(listens) || !self.knows(squash) {
                continue;
            }
            set_squash(&mut creature, uuid, squash);
            let tags = creature.neuron_tags_mut(uuid).expect("it is there");
            tags.set("discovered", squash);
            applied.push(proposal);
        }
        let Some(&first) = applied.first() else {
            self.log.warn(format!(
                "[Discovery {id}] No squash changes could be applied from {} candidates",
                proposals.len()
            ));
            return None;
        };
        let (uuid, squash) = (text(first, "neuronUuid"), text(first, "squash"));
        let summary = match applied.len() {
            1 => format!("🕵🏻‍♂️ Swapped {uuid} squash to {squash}"),
            count => format!("🕵🏻‍♂️ Updated squash on {count} neurons (eg {uuid} -> {squash})"),
        };
        self.finish_growth(base, creature, "change-squash", &applied, &summary)
    }

    fn finish_growth(
        &mut self,
        base: &Creature,
        mut creature: Creature,
        operation: &str,
        applied: &[&JsonObject],
        summary: &str,
    ) -> Option<Creature> {
        let id = self.id;
        let size = |creature: &Creature| {
            let structure = creature.structure();
            let neurons = structure.input + structure.neurons.len();
            (structure.synapses.len(), neurons)
        };
        let before = size(&creature);
        let repaired = self.make_valid(&mut creature, base, operation, &list(applied))?;
        let after = size(&creature);
        if before != after {
            self.log.warn(format!(
                "[Discovery {id}] fix() modified structure: synapses {} -> {}, neurons {} -> {}",
                before.0, after.0, before.1, after.1
            ));
        }
        debug_assert!(check(&creature).is_ok());
        if same_network(creature.structure(), base.structure()) {
            return None;
        }
        // What the creature remembers is of the network that it was.
        creature.clear_memetic();
        self.sign(&mut creature, summary, repaired);
        Some(creature)
    }
}

pub(super) fn set_squash(creature: &mut Creature, uuid: &str, squash: &str) {
    edit(creature, |structure| {
        let neuron = structure.neurons.iter_mut().find(|n| n.uuid == uuid);
        neuron.expect("the neuron is there").squash = Some(squash.to_string());
    });
}

/// Why the synapse `from` to `to` cannot be added.
fn refuse_synapse(creature: &Creature, from: &str, to: &str) -> Option<String> {
    let structure = creature.structure();
    let (Some(source), Some(target)) = (place(structure, from), place(structure, to)) else {
        return Some(format!(
            "Synapse endpoints {from} -> {to} could not be resolved, skipping"
        ));
    };
    if structure
        .synapses
        .iter()
        .any(|s| joins(s, from, to) && s.synapse_type.is_none())
    {
        return Some(format!("Synapse {from} -> {to} already exists, skipping"));
    }
    if !neuron(structure, to).is_some_and(listens) {
        return Some(format!(
            "Target neuron {to} not found or is not hidden/output, skipping synapse"
        ));
    }
    (structure.forward_only && source >= target).then(|| {
        format!(
            "Skipping synapse {from} -> {to}: violates forward-only constraint \
             (fromIndex={source}, toIndex={target})"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::construction::log::Log;

    fn base() -> Creature {
        Creature::from_json(
            r#"{"input":1,"output":1,
            "neurons":[{"uuid":"a","type":"hidden","bias":0.1,"squash":"IDENTITY"},
                {"uuid":"output-0","type":"output","bias":0,"squash":"IDENTITY"}],
            "synapses":[{"fromUUID":"input-0","toUUID":"a","weight":0.2},
                {"fromUUID":"a","toUUID":"output-0","weight":0.3}]}"#,
        )
        .expect("a creature")
    }

    #[test]
    fn a_squash_that_no_creature_can_run_is_left_out() {
        let base = base();
        let mut shop = Workshop {
            id: "test",
            issues: None,
            new_uuid: &mut || unreachable!("no neuron is added"),
            random: &mut || unreachable!("nothing is repaired"),
            log: Log::default(),
        };
        let swap = pairs([("neuronUuid", string("a")), ("squash", string("NOPE"))]);
        assert!(shop.change_squash(&base, &[&swap]).is_none());
        let add = pairs([
            ("fromNeuronUuid", string("input-0")),
            ("toNeuronUuid", string("output-0")),
            ("squash", string("")),
        ]);
        assert!(shop.add_neurons(&base, &[&add]).is_none());
        assert_ne!(shop.log, Log::default());
    }

    #[test]
    fn a_neuron_with_a_number_that_is_not_finite_does_not_stop_the_others() {
        let base = base();
        let mut shop = Workshop {
            id: "test",
            issues: None,
            new_uuid: &mut || "new".to_string(),
            random: &mut || unreachable!("nothing is repaired"),
            log: Log::default(),
        };
        let add = |from: &str, to: &str, bias: f64| {
            pairs([
                ("fromNeuronUuid", string(from)),
                ("toNeuronUuid", string(to)),
                ("squash", string("TANH")),
                ("bias", JsonValue::Number(bias)),
                ("incomingWeight", JsonValue::Number(0.5)),
                ("outgoingWeight", JsonValue::Number(0.5)),
            ])
        };
        let bad = add("input-0", "output-0", f64::INFINITY);
        let good = add("a", "output-0", 0.5);
        let grown = shop.add_neurons(&base, &[&bad, &good]).expect("a neuron");
        let neurons = &grown.structure().neurons;
        assert_eq!(neurons.len(), 3);
        assert!(neurons.iter().any(|n| n.uuid == "new" && n.bias == 0.5));
        assert_ne!(shop.log, Log::default());
    }
}
