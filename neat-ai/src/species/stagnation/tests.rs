use super::super::Build;
use super::*;

const WINDOWS: SpeciesStagnation = SpeciesStagnation {
    enabled: true,
    halt_window: 3,
    extinction_window: 5,
};

/// A generation with one creature in each species, which has the score beside it.
/// `squash` names the species.
fn generation(species: &[(&str, f64)]) -> (Genus, Vec<String>) {
    let mut genus = Genus::default();
    let keys = species.iter().map(|&(squash, _)| {
        let build = Build {
            neurons: 1,
            outputs: 1,
            synapses: 1,
            squashes: vec![(squash.to_string(), 1)],
        };
        genus.add(squash, &build).key.clone()
    });
    let keys = keys.collect();
    let scores: Vec<_> = species.iter().map(|&(_, score)| score).collect();
    genus.measure(&scores).expect("statistics");
    (genus, keys)
}

/// Follows `species` for so many generations. Each score rises by what is beside it.
fn follow(history: &mut History, generations: u32, species: &[(&str, f64, f64)]) -> Vec<String> {
    let mut keys = Vec::new();
    for generation in 0..generations {
        let scores = species
            .iter()
            .map(|&(squash, score, rise)| (squash, score + rise * f64::from(generation)));
        let (genus, those) = self::generation(&scores.collect::<Vec<_>>());
        history.follow(&genus);
        keys = those;
    }
    keys
}

fn shared(
    history: &History,
    keys: &[String],
    places: &[u64],
    windows: &SpeciesStagnation,
) -> Vec<u64> {
    let places = keys.iter().cloned().zip(places.iter().copied());
    let mut places: Vec<_> = places.collect();
    history.share(&mut places, windows);
    places.into_iter().map(|(_, places)| places).collect()
}

#[test]
fn a_flat_species_halts_and_then_goes() {
    let mut history = History::default();
    let mut standings = Vec::new();
    for _ in 0..7 {
        let keys = follow(&mut history, 1, &[("TANH", 1.0, 0.0)]);
        standings.push(history.standing(&keys[0], &WINDOWS));
    }
    use Standing::{Active, Extinct, Halted};
    assert_eq!(
        standings,
        [Active, Active, Active, Halted, Halted, Extinct, Extinct]
    );
}

#[test]
fn an_improvement_starts_the_count_again() {
    let mut history = History::default();
    let keys = follow(&mut history, 4, &[("TANH", 1.0, 0.0)]);
    assert_eq!(history.standing(&keys[0], &WINDOWS), Standing::Halted);
    follow(&mut history, 1, &[("TANH", 1.5, 0.0)]);
    assert_eq!(history.standing(&keys[0], &WINDOWS), Standing::Active);
}

#[test]
fn a_species_that_left_starts_afresh() {
    let mut history = History::default();
    let keys = follow(
        &mut history,
        4,
        &[("TANH", 1.0, 0.0), ("LOGISTIC", 1.0, 0.0)],
    );
    follow(&mut history, 1, &[("TANH", 1.0, 0.0)]);
    follow(
        &mut history,
        1,
        &[("TANH", 1.0, 0.0), ("LOGISTIC", 1.0, 0.0)],
    );
    assert_eq!(history.standing(&keys[0], &WINDOWS), Standing::Extinct);
    assert_eq!(history.standing(&keys[1], &WINDOWS), Standing::Active);
}

#[test]
fn a_generation_with_no_finite_score_does_not_count() {
    let mut history = History::default();
    follow(&mut history, 3, &[("TANH", 1.0, 0.0)]);
    let keys = follow(&mut history, 9, &[("TANH", f64::NEG_INFINITY, 0.0)]);
    assert_eq!(history.standing(&keys[0], &WINDOWS), Standing::Active);
    follow(&mut history, 1, &[("TANH", 1.0, 0.0)]);
    assert_eq!(history.standing(&keys[0], &WINDOWS), Standing::Halted);
}

#[test]
fn a_halted_species_gives_up_half() {
    let mut history = History::default();
    let keys = follow(
        &mut history,
        4,
        &[("TANH", 1.0, 0.0), ("LOGISTIC", 1.0, 0.1)],
    );
    assert_eq!(shared(&history, &keys, &[20, 20], &WINDOWS), [10, 30]);
    assert_eq!(shared(&history, &keys, &[7, 0], &WINDOWS), [3, 4]);
}

#[test]
fn an_extinct_species_gives_up_all_to_the_others_by_what_they_have() {
    let mut history = History::default();
    let species = [
        ("TANH", 0.2, 0.0),
        ("LOGISTIC", 1.0, 0.1),
        ("RELU", 0.5, 0.05),
    ];
    let keys = follow(&mut history, 6, &species);
    assert_eq!(shared(&history, &keys, &[8, 18, 6], &WINDOWS), [0, 24, 8]);
    // 7 split 5 to 4 is 3.89 and 3.11, and the odd place goes to the one that misses
    // more.
    assert_eq!(shared(&history, &keys, &[7, 5, 4], &WINDOWS), [0, 9, 7]);
    // Those that had nothing get as much each, and the odd one goes by key.
    let odd = shared(&history, &keys, &[5, 0, 0], &WINDOWS);
    let expected = if keys[1] < keys[2] {
        [0, 3, 2]
    } else {
        [0, 2, 3]
    };
    assert_eq!(odd, expected);
}

#[test]
fn the_places_stay_when_nobody_improves() {
    let mut history = History::default();
    let species = [("TANH", 1.0, 0.0), ("LOGISTIC", 1.0, 0.0)];
    let keys = follow(&mut history, 4, &species);
    assert_eq!(shared(&history, &keys, &[10, 6], &WINDOWS), [10, 6]);
    follow(&mut history, 2, &species);
    assert_eq!(shared(&history, &keys, &[4, 9], &WINDOWS), [0, 13]);
    assert_eq!(shared(&history, &keys, &[9, 9], &WINDOWS), [18, 0]);
}

#[test]
fn nothing_moves_when_it_is_off() {
    let mut history = History::default();
    let keys = follow(&mut history, 9, &[("TANH", 1.0, 0.0), ("RELU", 1.0, 0.0)]);
    let off = SpeciesStagnation {
        enabled: false,
        ..WINDOWS
    };
    assert_eq!(history.standing(&keys[0], &off), Standing::Active);
    assert_eq!(shared(&history, &keys, &[15, 25], &off), [15, 25]);
    assert!(shared(&history, &[], &[], &WINDOWS).is_empty());
}
