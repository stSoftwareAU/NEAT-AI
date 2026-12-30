use std::sync::Arc;

use tempfile::TempDir;

use super::*;
use crate::colour::Colours;
use crate::evolve::recorded::{self, Recorded, get, text};

fn started(folder: &TempDir) -> (State, Creature) {
    let (given, first) = recorded::given(folder.path());
    let notes = Arc::new(Notes::new(false, Colours(false)));
    (State::new(given, notes).unwrap(), first)
}

#[test]
fn a_run_starts_out_with_the_recorded_population() {
    let folder = TempDir::new().unwrap();
    let (mut run, first) = started(&folder);
    assert!(run.populate(first, Vec::new(), &|| true).unwrap());
    let recorded = Recorded::read();
    let expected = recorded.list("population");
    assert_eq!(run.members.len(), expected.len());
    for (place, (member, expected)) in run.members.iter().zip(expected).enumerate() {
        assert_eq!(member.uuid(), text(expected, "uuid"), "creature {place}");
        let expected = get(expected, "creature").to_string();
        let expected = Creature::from_json(&expected).unwrap();
        assert_eq!(
            member.creature().to_json().unwrap(),
            expected.to_json().unwrap(),
            "creature {place}"
        );
    }
}
