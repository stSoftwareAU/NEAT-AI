//! The name that a creature gets from what it is.

use neat_core::Creature;
use sha1::{Digest, Sha1};

use crate::js_text::number;
use crate::random::write_uuid;

/// The namespace of these UUIDs, `843dc7df-f60b-47f6-823d-2992e0a4295c`.
const NAMESPACE: u128 = 0x843d_c7df_f60b_47f6_823d_2992_e0a4_295c;

/// The UUID, of version 5, that follows from the neurons and synapses of
/// `creature`. Two creatures that compute the same with the same parts share it,
/// whatever order the parts are in. Tags and memetic records don't count.
///
/// Files of creatures have these UUIDs as names, so what they are made from can
/// never change.
pub fn identity(creature: &Creature) -> String {
    let structure = creature.structure();
    let frozen = |frozen: Option<bool>| if frozen == Some(true) { "1" } else { "" };
    let neurons = structure.neurons.iter().map(|neuron| {
        [
            neuron.uuid.as_str(),
            &neuron.neuron_type,
            &number(neuron.bias),
            neuron.squash.as_deref().unwrap_or_default(),
            frozen(neuron.frozen),
        ]
        .join("\t")
    });
    let synapses = structure.synapses.iter().map(|synapse| {
        [
            synapse.from_uuid.as_str(),
            &synapse.to_uuid,
            &number(synapse.weight),
            synapse.synapse_type.as_deref().unwrap_or_default(),
            frozen(synapse.frozen),
        ]
        .join("\t")
    });
    let mut hash = Sha1::new_with_prefix(NAMESPACE.to_be_bytes());
    hash.update(sorted(neurons.collect()));
    hash.update("\n\n");
    hash.update(sorted(synapses.collect()));
    let hash = hash.finalize();
    let bytes = hash[..16].try_into().expect("a SHA-1 has 20 bytes");
    write_uuid(bytes, 5)
}

/// The lines in the order that JavaScript's `sort` gives them.
fn sorted(mut lines: Vec<String>) -> String {
    if lines.iter().all(|line| line.is_ascii()) {
        lines.sort_unstable();
    } else {
        lines.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    }
    lines.join("\n")
}
