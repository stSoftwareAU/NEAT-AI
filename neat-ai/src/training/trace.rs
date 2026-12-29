//! Lines a training trace up with the creature that is left once the unused
//! synapses are gone (Issue #3873). Only the names of the rows are needed.

use std::collections::{HashMap, HashSet};

/// A synapse, by the names of its ends and its role.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Synapse<'a> {
    /// The UUID of the neuron it leaves.
    pub from: Option<&'a str>,
    /// The UUID of the neuron it enters.
    pub to: Option<&'a str>,
    /// Its role in an `IF`, if it has one.
    pub role: Option<&'a str>,
}

/// The rows of a creature or of its trace.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Rows<'a> {
    /// Each neuron's UUID.
    pub neurons: Vec<Option<&'a str>>,
    /// Each synapse.
    pub synapses: Vec<Synapse<'a>>,
}

/// A neuron row of the trace to keep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeptNeuron {
    /// Its row in the trace.
    pub row: usize,
    /// The row of the same neuron in the creature.
    pub creature_row: usize,
}

/// A synapse row of the trace to keep.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeptSynapse {
    /// Its row in the trace.
    pub row: usize,
    /// The row of the matching synapse in the creature: the same role, or the
    /// pair's row without one when `untyped`.
    pub creature_row: usize,
    /// Whether it must lose its role.
    pub untyped: bool,
}

/// The rows of the trace to keep, in the trace's order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Alignment {
    /// The neurons.
    pub neurons: Vec<KeptNeuron>,
    /// The synapses.
    pub synapses: Vec<KeptSynapse>,
}

/// Which rows of `trace` still describe something in `creature`.
pub fn align(creature: &Rows, trace: &Rows) -> Alignment {
    let creature_rows: HashMap<&str, usize> = creature
        .neurons
        .iter()
        .enumerate()
        .filter_map(|(row, uuid)| Some(((*uuid)?, row)))
        .collect();
    let neurons = trace.neurons.iter().enumerate();
    let neurons = neurons
        .filter_map(|(row, uuid)| {
            let creature_row = *creature_rows.get((*uuid)?)?;
            Some(KeptNeuron { row, creature_row })
        })
        .collect();

    // The roles each pair still has, and the row of each. No role is "".
    let mut roles: HashMap<(&str, &str), HashMap<&str, usize>> = HashMap::new();
    for (row, synapse) in creature.synapses.iter().enumerate() {
        if let (Some(from), Some(to)) = (synapse.from, synapse.to) {
            let role = synapse.role.unwrap_or("");
            roles.entry((from, to)).or_default().insert(role, row);
        }
    }
    let mut stripped = HashSet::new();
    let synapses = trace.synapses.iter().enumerate();
    let synapses = synapses
        .filter_map(|(row, synapse)| {
            let pair = (synapse.from?, synapse.to?);
            let roles = roles.get(&pair)?;
            if let Some(&creature_row) = roles.get(synapse.role.unwrap_or("")) {
                return Some(KeptSynapse {
                    row,
                    creature_row,
                    untyped: false,
                });
            }
            // An `IF` that became another squash loses its roles, and must not
            // lose its sources with them: the first row of the pair stays.
            let &creature_row = roles.get("")?;
            stripped.insert(pair).then_some(KeptSynapse {
                row,
                creature_row,
                untyped: true,
            })
        })
        .collect();
    Alignment { neurons, synapses }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synapse(
        from: &'static str,
        to: &'static str,
        role: Option<&'static str>,
    ) -> Synapse<'static> {
        Synapse {
            from: Some(from),
            to: Some(to),
            role,
        }
    }

    fn synapses(
        creature: &[Synapse<'static>],
        trace: &[Synapse<'static>],
    ) -> Vec<(usize, usize, bool)> {
        let rows = |synapses: &[Synapse<'static>]| Rows {
            neurons: Vec::new(),
            synapses: synapses.to_vec(),
        };
        let kept = align(&rows(creature), &rows(trace)).synapses;
        kept.iter()
            .map(|kept| (kept.row, kept.creature_row, kept.untyped))
            .collect()
    }

    #[test]
    fn a_role_that_is_still_there_is_kept() {
        let creature = [synapse("a", "b", Some("positive")), synapse("a", "c", None)];
        let trace = [synapse("a", "c", None), synapse("a", "b", Some("positive"))];
        assert_eq!(synapses(&creature, &trace), [(0, 1, false), (1, 0, false)]);
    }

    #[test]
    fn a_pair_that_lost_its_roles_keeps_its_first_row() {
        let creature = [synapse("a", "b", None)];
        let one = [synapse("a", "b", Some("condition"))];
        assert_eq!(synapses(&creature, &one), [(0, 0, true)]);

        let two = [
            synapse("a", "b", Some("positive")),
            synapse("a", "b", Some("negative")),
        ];
        assert_eq!(synapses(&creature, &two), [(0, 0, true)]);
    }

    #[test]
    fn a_pair_or_a_role_that_is_gone_is_dropped() {
        let creature = [
            synapse("a", "b", Some("positive")),
            synapse("a", "b", Some("condition")),
        ];
        let trace = [
            synapse("a", "c", None),
            synapse("b", "a", Some("positive")),
            synapse("a", "b", Some("negative")),
            synapse("a", "b", None),
        ];
        assert_eq!(synapses(&creature, &trace), []);
    }

    #[test]
    fn a_row_without_uuids_is_dropped() {
        let nameless = Synapse::default();
        let half = Synapse {
            from: Some("a"),
            ..nameless
        };
        assert_eq!(synapses(&[nameless, half], &[nameless, half]), []);
    }

    #[test]
    fn neurons_the_creature_still_has_are_kept_in_trace_order() {
        let creature = Rows {
            neurons: vec![Some("a"), None, Some("b")],
            synapses: Vec::new(),
        };
        let trace = Rows {
            neurons: vec![Some("b"), Some("gone"), None, Some("a")],
            synapses: Vec::new(),
        };
        let expected = [
            KeptNeuron {
                row: 0,
                creature_row: 2,
            },
            KeptNeuron {
                row: 3,
                creature_row: 0,
            },
        ];
        assert_eq!(align(&creature, &trace).neurons, expected);
    }
}
