//! Every candidate that one discovery leads to.

use neat_core::{Creature, JsonObject, JsonValue};

use super::describe::{Change, coordinated, link, short_id, squash_change, tiny};
use super::fields::{ends, number, object, objects, optional_number, pairs, string, text};
use super::removal::{Reason, remove_every_synapse};
use super::workshop::{Built, Workshop, counted, place};
use crate::discovery::success_cache::Removal;

/// What error analysis proposes.
#[derive(Clone)]
pub(super) struct Discovery<'a> {
    pub(super) neurons: Vec<&'a JsonObject>,
    pub(super) synapses: Vec<&'a JsonObject>,
    pub(super) squashes: Vec<&'a JsonObject>,
    pub(super) harmful_synapse: Option<&'a JsonObject>,
    /// The most harmful first.
    pub(super) harmful_neurons: Vec<&'a JsonObject>,
    /// Those that hardly matter.
    pub(super) low_impact: Vec<&'a JsonObject>,
    /// Several small steps that only help together.
    pub(super) plans: Vec<&'a JsonObject>,
}

impl<'a> Discovery<'a> {
    fn new(discovery: &'a JsonObject) -> Self {
        let list = |name| objects(discovery, name);
        Self {
            neurons: list("addHelpfulNeurons"),
            synapses: list("addHelpfulSynapses"),
            squashes: list("candidateSquashes"),
            harmful_synapse: object(discovery, "removeHarmfulSynapse"),
            harmful_neurons: list("removeHarmfulNeurons"),
            low_impact: list("removalCandidates"),
            plans: list("coordinatedStructuralCandidates"),
        }
    }
}

/// What a proposal should gain.
pub(super) fn gain(proposal: &JsonObject) -> Option<f64> {
    optional_number(proposal, "expectedCreatureScoreGain")
}

fn samples(proposal: &JsonObject) -> Option<f64> {
    optional_number(proposal, "totalCount")
}

/// The gain that `proposals` should bring on average, where one that more
/// samples speak for counts for more, and how many samples there were.
fn average(proposals: &[&JsonObject]) -> (Option<f64>, Option<f64>) {
    let (mut gains, mut weights, mut count) = (0.0, 0.0, 0.0);
    for proposal in proposals {
        let Some(gain) = gain(proposal).filter(|gain| gain.is_finite()) else {
            continue;
        };
        let samples = samples(proposal).filter(|samples| samples.is_finite());
        let weight = samples.unwrap_or(1.0).max(1.0);
        gains += gain * weight;
        weights += weight;
        count += samples.unwrap_or(0.0);
    }
    (
        (weights > 0.0).then_some(gains / weights),
        (count > 0.0).then_some(count),
    )
}

impl Workshop<'_> {
    /// Every candidate that `discovery` leads to, each made from `base`.
    ///
    /// `removals` are the neurons that others did better without. Unless
    /// `singles_only`, proposals are tried together as well as one by one.
    pub fn build(
        &mut self,
        base: &Creature,
        discovery: &JsonObject,
        removals: &[Removal],
        singles_only: bool,
    ) -> Vec<Built> {
        let proposed = Discovery::new(discovery);
        // What does not work by itself is left out of the largest combination.
        let mut works = proposed.clone();
        let mut built = Vec::new();

        if !singles_only {
            match self.all_neurons(base, &proposed.neurons) {
                Some(candidate) => built.push(candidate),
                None => works.neurons.clear(),
            }
        }
        self.each(&mut built, &proposed.neurons, "neuron", |shop, proposal| {
            shop.one_neuron(base, proposal)
        });
        self.plans(&mut built, base, &proposed.plans);

        let mut grown = None;
        if !singles_only {
            match self.all_synapses(base, &proposed.synapses) {
                Some(candidate) => {
                    grown = Some(candidate.creature.clone());
                    built.push(candidate);
                }
                None => works.synapses.clear(),
            }
        }
        self.each(
            &mut built,
            &proposed.synapses,
            "synapse",
            |shop, proposal| shop.one_synapse(base, proposal),
        );
        if let Some(harmful) = proposed.harmful_synapse {
            if let Some(removed) = self.without_synapse(base, harmful) {
                let regrown = grown.as_ref().and_then(|_| {
                    self.replace_synapse(&removed.creature, harmful, &proposed.synapses)
                });
                built.push(removed);
                built.extend(regrown);
            } else {
                works.harmful_synapse = None;
            }
        }

        if !singles_only {
            match self.all_squashes(base, &proposed.squashes) {
                Some(candidate) => {
                    built.push(candidate);
                    built.extend(grown.and_then(|grown| self.squashes_too(&grown, &proposed)));
                }
                None => works.squashes.clear(),
            }
        }
        self.each(
            &mut built,
            &proposed.squashes,
            "squash",
            |shop, proposal| shop.one_squash(base, proposal),
        );

        if let Some(&harmful) = proposed.harmful_neurons.first() {
            match self.without_harmful_neuron(base, harmful) {
                Some(candidate) => built.push(candidate),
                None => works.harmful_neurons.clear(),
            }
        }
        self.low_impact(&mut built, base, &proposed.low_impact);
        built.extend(self.remove_as_before(base, removals));
        if !singles_only {
            built.extend(self.everything(base, &proposed, &works));
        }
        built
    }

    /// Makes one candidate of each proposal.
    fn each(
        &mut self,
        built: &mut Vec<Built>,
        proposals: &[&JsonObject],
        what: &str,
        mut make: impl FnMut(&mut Self, &JsonObject) -> Option<Built>,
    ) {
        let before = built.len();
        for proposal in proposals {
            built.extend(make(self, proposal));
        }
        let skipped = proposals.len() - (built.len() - before);
        if skipped > 0 {
            self.log.info(format!(
                "[DiscoveryCandidates] Skipped {skipped}/{} individual {what} candidate{} \
                 (structure change returned undefined)",
                proposals.len(),
                if skipped == 1 { "" } else { "s" }
            ));
        }
    }

    /// Says that proposals did not work together, when there were any.
    fn not_together(&mut self, change_type: &str, count: usize, what: &str) {
        if count > 0 {
            self.log.info(format!(
                "[DiscoveryCandidates] Combined {change_type} candidate not created ({} suggested \
                 but structure change returned undefined)",
                counted(count, what)
            ));
        }
    }

    fn all_neurons(&mut self, base: &Creature, proposals: &[&JsonObject]) -> Option<Built> {
        let count = proposals.len();
        let Some(creature) = self.add_neurons(base, proposals) else {
            self.not_together("add-neurons", count, "neuron");
            return None;
        };
        let description = format!("💡 Added {}", counted(count, "helpful neuron"));
        let (gain, samples) = average(proposals);
        let change = Change::new("add-neurons", description).expecting(gain, samples);
        Some(change.made(creature))
    }

    fn one_neuron(&mut self, base: &Creature, proposal: &JsonObject) -> Option<Built> {
        let creature = self.add_neurons(base, &[proposal])?;
        let structure = base.structure();
        let mut neurons = creature.structure().neurons.iter();
        let added = neurons.find(|n| place(structure, &n.uuid).is_none());
        let added = added.map_or("", |neuron| short_id(&neuron.uuid));
        let mut details = pairs([("addedNeuronShortID", string(added))]);
        for name in [
            "fromNeuronUuid",
            "toNeuronUuid",
            "incomingWeight",
            "outgoingWeight",
            "bias",
            "squash",
        ] {
            let value = proposal.get(name).cloned();
            details.insert(name, value.unwrap_or(JsonValue::Null));
        }
        let description = format!(
            "💡 Added neuron {} -> {} -> {}",
            short_id(text(proposal, "fromNeuronUuid")),
            text(proposal, "squash"),
            short_id(text(proposal, "toNeuronUuid"))
        );
        let change = Change::new("add-neurons", description)
            .expecting(gain(proposal), samples(proposal))
            .with("neuronDetails", &details)
            .with("neuronCandidate", proposal);
        Some(change.made(creature))
    }

    fn all_synapses(&mut self, base: &Creature, proposals: &[&JsonObject]) -> Option<Built> {
        let count = proposals.len();
        let Some(creature) = self.add_synapses(base, proposals) else {
            self.not_together("add-synapses", count, "synapse");
            return None;
        };
        let description = format!("🔗 Added {}", counted(count, "helpful synapse"));
        let (gain, samples) = average(proposals);
        let change = Change::new("add-synapses", description).expecting(gain, samples);
        Some(change.made(creature))
    }

    fn one_synapse(&mut self, base: &Creature, proposal: &JsonObject) -> Option<Built> {
        let creature = self.add_synapses(base, &[proposal])?;
        let description = format!("🔗 Added helpful synapse {}", link(proposal));
        let change = Change::new("add-synapses", description)
            .expecting(gain(proposal), samples(proposal))
            .with("synapseCandidate", proposal);
        Some(change.made(creature))
    }

    fn all_squashes(&mut self, base: &Creature, proposals: &[&JsonObject]) -> Option<Built> {
        let count = proposals.len();
        let Some(creature) = self.change_squash(base, proposals) else {
            self.not_together("change-squash", count, "squash");
            return None;
        };
        let description = if count <= 3 {
            let changes = proposals
                .iter()
                .map(|proposal| squash_change(base, proposal));
            let changes = changes.collect::<Vec<_>>().join(", ");
            format!("🎨 Changed activation function for {changes}")
        } else {
            format!("🎨 Changed activation function on {count} high-error neurons")
        };
        let (gain, _) = average(proposals);
        let change = Change::new("change-squash", description).expecting(gain, None);
        Some(change.made(creature))
    }

    fn one_squash(&mut self, base: &Creature, proposal: &JsonObject) -> Option<Built> {
        let creature = self.change_squash(base, &[proposal])?;
        let what = squash_change(base, proposal);
        let description = format!("🎨 Changed activation function for {what}");
        let change = Change::new("change-squash", description)
            .expecting(gain(proposal), None)
            .with("squashCandidate", proposal);
        Some(change.made(creature))
    }

    /// The squashes on `grown`, which has the proposed synapses.
    fn squashes_too(&mut self, grown: &Creature, proposed: &Discovery) -> Option<Built> {
        let creature = self.change_squash(grown, &proposed.squashes)?;
        let description = format!(
            "⚡ Added {} and updated {}",
            counted(proposed.synapses.len(), "helpful synapse"),
            counted(proposed.squashes.len(), "neuron activation")
        );
        Some(Change::new("combo-add-change", description).made(creature))
    }

    fn without_synapse(&mut self, base: &Creature, proposal: &JsonObject) -> Option<Built> {
        let creature = self.remove_synapse(base, proposal)?;
        let (from, to) = ends(proposal);
        let details = pairs([
            ("fromNeuronUuid", string(from)),
            ("toNeuronUuid", string(to)),
        ]);
        let description = format!("✂️ Removed harmful synapse {}", link(proposal));
        let change = Change::new("remove-synapse", description)
            .expecting(gain(proposal).map(f64::abs), samples(proposal))
            .with("synapseDetails", &details)
            .with("harmfulSynapseCandidate", proposal);
        Some(change.made(creature))
    }

    /// `removed`, which lacks the synapse `harmful`, with the proposed ones.
    fn replace_synapse(
        &mut self,
        removed: &Creature,
        harmful: &JsonObject,
        proposals: &[&JsonObject],
    ) -> Option<Built> {
        let creature = self.add_synapses(removed, proposals)?;
        let cleared = remove_every_synapse(self, &creature, harmful);
        let cleared = self.or_not_combined(cleared, "remove-synapse")?;
        let added = counted(proposals.len(), "discovered helpful synapse");
        let description = format!("🔧 Removed harmful synapse and added {added}");
        let change = Change::new("combo-add-remove", description);
        Some(change.made(cleared.unwrap_or(creature)))
    }

    fn without_harmful_neuron(&mut self, base: &Creature, proposal: &JsonObject) -> Option<Built> {
        let creature = self.remove_neuron(base, proposal, Reason::Harmful)?;
        let description = format!(
            "💀 Removed harmful neuron {} (error: {})",
            short_id(text(proposal, "neuronUuid")),
            tiny(proposal, "errorMagnitude")
        );
        let change = Change::new("remove-neuron", description)
            .expecting(gain(proposal), optional_number(proposal, "sampleCount"))
            .with("harmfulNeuronCandidate", proposal);
        Some(change.made(creature))
    }

    fn low_impact(&mut self, built: &mut Vec<Built>, base: &Creature, proposals: &[&JsonObject]) {
        if proposals.is_empty() {
            return;
        }
        let before = built.len();
        // Counted in the order in which they first happen.
        let mut failures: Vec<(&str, usize)> = Vec::new();
        for &proposal in proposals {
            let uuid = text(proposal, "neuronUuid");
            let removed = if place(base.structure(), uuid).is_none() {
                Err("neuron_not_found")
            } else {
                self.remove_neuron(base, proposal, Reason::LowImpact)
                    .ok_or("removal_returned_undefined")
            };
            match removed {
                Ok(creature) => {
                    let description = format!(
                        "🪶 Removed neuron {} (impact: {})",
                        short_id(uuid),
                        tiny(proposal, "impact")
                    );
                    let change = Change::new("remove-low-impact", description);
                    built.push(change.with("removalCandidate", proposal).made(creature));
                }
                Err(reason) => match failures.iter_mut().find(|(known, _)| *known == reason) {
                    Some((_, count)) => *count += 1,
                    None => failures.push((reason, 1)),
                },
            }
        }

        let succeeded = built.len() - before;
        let why = failures
            .iter()
            .map(|(why, count)| format!("{why}: {count}"));
        let why = why.collect::<Vec<_>>().join(", ");
        self.log.info(format!(
            "[DiscoveryCandidates] Removal candidates: {} total, {succeeded} succeeded, {} failed{}",
            proposals.len(),
            proposals.len() - succeeded,
            if why.is_empty() { String::new() } else { format!(" ({why})") }
        ));
        let mut lowest = proposals.to_vec();
        let impact = |proposal: &JsonObject| number(proposal, "impact");
        lowest.sort_by(|a, b| impact(a).total_cmp(&impact(b)));
        lowest.truncate(10);
        let details = lowest.iter().map(|proposal| {
            let uuid = short_id(text(proposal, "neuronUuid"));
            format!("{uuid}:{}", tiny(proposal, "impact"))
        });
        let details = details.collect::<Vec<_>>().join(", ");
        self.log.info(format!(
            "[DiscoveryCandidates] Top {} lowest-impact removal candidates: {details}",
            lowest.len()
        ));
    }

    fn plans(&mut self, built: &mut Vec<Built>, base: &Creature, plans: &[&JsonObject]) {
        let mut skipped = 0;
        for &plan in plans {
            let creature = match self.apply_coordinated(base, plan) {
                Ok(creature) => creature,
                Err(cause) => {
                    skipped += 1;
                    self.log.info(format!(
                        "[DiscoveryCandidates] Skipped coordinated-structural candidate (apply \
                         failed): {cause}"
                    ));
                    continue;
                }
            };
            let description = coordinated(&objects(plan, "operations"));
            let change = Change::new("coordinated-structural", description)
                .expecting(gain(plan), None)
                .with("coordinatedStructuralCandidate", plan);
            built.push(change.made(creature));
        }
        if skipped > 0 {
            self.log.info(format!(
                "[DiscoveryCandidates] Skipped {skipped}/{} coordinated-structural candidate{} \
                 (apply failed)",
                plans.len(),
                if skipped == 1 { "" } else { "s" }
            ));
        }
    }
}
