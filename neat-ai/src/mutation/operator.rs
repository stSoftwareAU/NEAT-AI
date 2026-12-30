//! The names of the operators, and which of them change more than numbers.

use neat_core::mutate::MutationOperator::{self, *};

use crate::Error;

/// What NEAT-AI calls each of them.
const NAMES: [(MutationOperator, &str); 13] = [
    (SubSelfConnection, "SUB_SELF_CONN"),
    (SubBackConnection, "SUB_BACK_CONN"),
    (AddSelfConnection, "ADD_SELF_CONN"),
    (AddBackConnection, "ADD_BACK_CONN"),
    (AddConnection, "ADD_CONN"),
    (AddSkipConnection, "ADD_SKIP_CONN"),
    (ModifyWeight, "MOD_WEIGHT"),
    (ModifyBias, "MOD_BIAS"),
    (ModifySquash, "MOD_SQUASH"),
    (SwapNeurons, "SWAP_NODES"),
    (AddNeuron, "ADD_NODE"),
    (SubNeuron, "SUB_NODE"),
    (SubConnection, "SUB_CONN"),
];

/// The operator called `name`.
pub fn operator(name: &str) -> Result<MutationOperator, Error> {
    let found = NAMES.iter().find(|(_, known)| *known == name);
    found
        .map(|&(operator, _)| operator)
        .ok_or_else(|| Error::invalid(format!("there is no mutation called '{name}'")))
}

/// What NEAT-AI calls `operator`.
pub fn name(operator: MutationOperator) -> &'static str {
    let found = NAMES.iter().find(|(known, _)| *known == operator);
    found.map_or("unknown", |&(_, name)| name)
}

/// Whether it changes a weight or a bias and nothing else.
pub(super) fn moves_a_number(operator: MutationOperator) -> bool {
    matches!(operator, ModifyWeight | ModifyBias)
}

/// Whether it is one that a creature grows by.
pub(super) fn grows(operator: MutationOperator) -> bool {
    matches!(operator, AddNeuron | AddConnection)
}

/// Whether it needs a creature whose signals may run backwards.
pub(super) fn is_recurrent(operator: MutationOperator) -> bool {
    matches!(
        operator,
        AddBackConnection | SubBackConnection | AddSelfConnection | SubSelfConnection
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_name_is_the_one_that_core_reads() {
        for (known, called) in NAMES {
            let read: MutationOperator = serde_json::from_str(&format!("\"{called}\"")).unwrap();
            assert_eq!(read, known);
            assert_eq!(operator(called), Ok(known));
            assert_eq!(name(known), called);
        }
    }

    #[test]
    fn a_name_that_is_not_known_is_refused() {
        let refused = operator("ADD_LAYER").unwrap_err();
        assert_eq!(
            refused.to_string(),
            "there is no mutation called 'ADD_LAYER'"
        );
    }
}
