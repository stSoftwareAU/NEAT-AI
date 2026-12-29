//! The choice of what discovery tries. The recorded cases are what the
//! TypeScript chose from the same candidates and random numbers (NEAT-AI#4469).

mod common;

use std::collections::HashSet;

use neat_ai::discovery::candidate_selection::{Proposal, Rules, Selection, select};
use neat_core::{JsonObject, JsonValue};

use common::{cases, fields, given, number, text};

fn count(case: &JsonObject, name: &str) -> usize {
    number(case.get(name)) as usize
}

fn items<'a>(case: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    case.get(name)
        .and_then(JsonValue::as_array)
        .expect("a list")
}

fn places(case: &JsonObject, name: &str) -> Vec<usize> {
    let places = items(case, name).iter();
    places.map(|place| number(Some(place)) as usize).collect()
}

fn strings(list: &[JsonValue]) -> Vec<String> {
    let strings = list.iter().map(|text| text.as_str().expect("text"));
    strings.map(str::to_string).collect()
}

#[test]
fn the_same_draws_choose_what_typescript_chose() {
    let cases = cases("candidate-selection");
    let cases = cases.as_array().expect("a list of cases");
    assert!(cases.len() > 80);
    for case in cases {
        let case = fields(case);
        let name = text(case, "name");
        let proposals = items(case, "candidates").iter().map(|candidate| {
            let candidate = fields(candidate);
            Proposal {
                change: fields(candidate.get("change").expect("a change")),
                failed_before: candidate.get("cached").is_some(),
            }
        });
        let proposals: Vec<_> = proposals.collect();
        let successes = given(case, "successfulRemovals")
            .and_then(JsonValue::as_array)
            .map(|list| strings(list).into_iter().collect::<HashSet<_>>());
        let minimums = fields(case.get("minimums").expect("minimums"));
        let rules = Rules {
            threads: count(case, "threadCount"),
            add_neurons: count(minimums, "addNeurons"),
            add_synapses: count(minimums, "addSynapses"),
            change_squash: count(minimums, "changeSquash"),
            removals: count(minimums, "removeLowImpact"),
            retry_failures: case.get("retryFailures").is_some_and(JsonValue::is_truthy),
            successful_removals: successes.as_ref(),
        };

        let mut draws = items(case, "draws").iter();
        let selection = select(&proposals, &rules, &mut || {
            let draw = draws.next();
            draw.unwrap_or_else(|| panic!("{name}: too many draws"))
                .as_number()
                .expect("a number")
        });
        let expected = Selection {
            selected: places(case, "selected"),
            skipped: places(case, "skipped"),
            lines: strings(items(case, "lines")),
        };
        assert_eq!(selection.expect(name), expected, "{name}");
        assert_eq!(draws.len(), 0, "{name}: too few draws");
    }
}
