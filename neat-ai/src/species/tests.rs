use super::*;

fn build(neurons: usize, outputs: usize, synapses: usize, squashes: &[(&str, usize)]) -> Build {
    let squashes = squashes
        .iter()
        .map(|&(squash, count)| (squash.to_string(), count));
    Build {
        neurons,
        outputs,
        synapses,
        squashes: squashes.collect(),
    }
}

/// A creature of one output and `hidden` other neurons, which all have `squash`.
fn plain(hidden: usize, squash: &str) -> Build {
    build(hidden + 1, 1, hidden + 1, &[(squash, hidden + 1)])
}

/// The keys and what they are made of, as the TypeScript package gave them before
/// Issue #4496.
#[test]
fn a_key_is_the_one_that_typescript_gave() {
    let recorded = [
        (
            build(1, 1, 2, &[("IDENTITY", 1)]),
            (0, 1, "IDENTITY:L"),
            "413de85d-363e-5e1b-819d-07ac9112aca7",
        ),
        (
            build(11, 1, 40, &[("TANH", 2), ("IDENTITY", 3), ("LOGISTIC", 6)]),
            (1, 1, "IDENTITY:M,LOGISTIC:H,TANH:L"),
            "80f6230c-b36d-503a-a137-63523cdd8f85",
        ),
        (
            build(
                12,
                2,
                23,
                &[
                    ("ReLU", 5),
                    ("LeakyReLU", 2),
                    ("HARD_TANH", 1),
                    ("LogSigmoid", 4),
                ],
            ),
            (1, 0, "HARD_TANH:L,LeakyReLU:L,LogSigmoid:M,ReLU:M"),
            "c5170eb6-27d7-5d7b-8b79-1e5677bcd0ea",
        ),
        (
            build(
                25,
                3,
                175,
                &[
                    ("Softplus", 6),
                    ("SOFTSIGN", 5),
                    ("StdInverse", 3),
                    ("SINUSOID", 11),
                ],
            ),
            (2, 3, "SINUSOID:H,Softplus:H,SOFTSIGN:M,StdInverse:M"),
            "f262abf1-dbe3-57c4-b791-90fa733fa846",
        ),
        (
            build(0, 0, 0, &[]),
            (0, 0, ""),
            "67846322-b9b8-5542-8ae2-ba143f2210e8",
        ),
    ];
    for (build, (neurons, connectivity, squashes), key) in recorded {
        let likeness = build.likeness();
        let expected = Likeness {
            neurons,
            connectivity,
            squashes: squashes.to_string(),
        };
        assert_eq!(likeness, expected);
        assert_eq!(likeness.key(), key);
    }
}

#[test]
fn like_creatures_share_a_species() {
    let mut genus = Genus::default();
    let first = genus.add("a", &plain(2, "TANH")).key.clone();
    assert_eq!(genus.add("b", &plain(2, "TANH")).key, first);
    assert_ne!(genus.add("c", &plain(2, "LOGISTIC")).key, first);
    let members: Vec<_> = genus.species().iter().map(|one| &one.members[..]).collect();
    assert_eq!(members, [&[0, 1][..], &[2]]);
}

/// Two creatures share a species while they are about as big, about as connected and
/// have the same squashes in about the same shares.
#[test]
fn creatures_that_are_about_alike_share_a_species() {
    let key = |build: &Build| build.likeness().key();
    let few = |tanh| {
        build(
            tanh + 3,
            2,
            8,
            &[("TANH", tanh), ("LOGISTIC", 1), ("IF", 2)],
        )
    };
    let one = key(&few(3));
    assert_eq!(key(&few(4)), one, "one neuron more");
    let larger = Build {
        neurons: 16,
        ..few(3)
    };
    assert_ne!(key(&larger), one, "ten neurons more");
    let connected = Build {
        synapses: 16,
        ..few(3)
    };
    assert_ne!(key(&connected), one, "more synapses per neuron");
    let other_shares = build(6, 2, 8, &[("TANH", 1), ("LOGISTIC", 3), ("IF", 2)]);
    assert_ne!(key(&other_shares), one, "the squashes in other shares");
    let other_squash = build(6, 2, 8, &[("Cosine", 3), ("LOGISTIC", 1), ("IF", 2)]);
    assert_ne!(key(&other_squash), one, "another squash");
}

#[test]
fn a_creature_joins_once() {
    let mut genus = Genus::default();
    let first = genus.add("a", &plain(2, "TANH")).key.clone();
    assert_eq!(genus.add("a", &plain(30, "LOGISTIC")).key, first);
    assert_eq!(genus.species().len(), 1);
    assert_eq!(genus.species()[0].members, [0]);
}

#[test]
fn statistics_leave_out_scores_that_are_not_finite() {
    let statistics = Statistics::of(&[10.0, f64::NEG_INFINITY, f64::NAN, 2.0]);
    let expected = Statistics {
        size: 4,
        best: 10.0,
        mean: 6.0,
        adjusted: 2.5,
    };
    assert_eq!(statistics, expected);
}

#[test]
fn a_species_of_one_keeps_its_score() {
    let Statistics {
        best,
        mean,
        adjusted,
        ..
    } = Statistics::of(&[-0.42]);
    assert_eq!([best, mean, adjusted], [-0.42; 3]);
}

#[test]
fn no_finite_score_leaves_only_a_size() {
    assert_eq!(Statistics::of(&[]), Statistics::default());
    let nothing = Statistics {
        size: 1,
        ..Statistics::default()
    };
    assert_eq!(Statistics::of(&[f64::NAN]), nothing);
}

#[test]
fn every_species_is_measured_by_its_own_members() {
    let mut genus = Genus::default();
    genus.add("a", &plain(2, "TANH"));
    genus.add("b", &plain(2, "LOGISTIC"));
    genus.add("c", &plain(2, "TANH"));
    genus.measure(&[10.0, 4.0, 6.0]).expect("statistics");
    let statistics: Vec<_> = genus.species().iter().map(|one| one.statistics).collect();
    assert_eq!(
        statistics,
        [Statistics::of(&[10.0, 6.0]), Statistics::of(&[4.0])]
    );

    let refused = genus.measure(&[1.0]).expect_err("two are missing");
    assert!(
        refused
            .to_string()
            .contains("3 creatures do not go with 1 scores")
    );
}

#[test]
fn the_closest_species_is_near_in_size() {
    let mut genus = Genus::default();
    let mut add = |uuid: &str, hidden, squash| genus.add(uuid, &plain(hidden, squash)).key.clone();
    let own = add("own", 5, "TANH");
    let far = add("far", 9, "LOGISTIC");
    let near = add("near", 3, "RELU");
    let closest = |genus: &Genus, uuid, hidden: usize| {
        let closest = genus.closest(uuid, hidden + 1);
        closest.map(|species| species.key.clone())
    };
    assert_eq!(closest(&genus, "own", 5), Some(near.clone()));
    // A creature of no species may find any.
    assert_eq!(closest(&genus, "stranger", 5), Some(own.clone()));
    assert_eq!(closest(&genus, "near", 7), Some(own));

    // Of two that are as near, it is the first, unless the other has more members.
    assert_eq!(closest(&genus, "own", 6), Some(far));
    genus.add("near too", &plain(3, "RELU"));
    assert_eq!(closest(&genus, "own", 6), Some(near));
}

#[test]
fn a_lone_species_has_none_close_to_it() {
    let mut genus = Genus::default();
    genus.add("a", &plain(2, "TANH"));
    assert!(genus.closest("a", 3).is_none());
}

/// A genus of species that have these scores, one list for each. Gives the places by
/// species, in the order of the lists.
fn places(scores: &[&[f64]], places: u64, least: u64) -> Vec<u64> {
    let mut genus = Genus::default();
    let mut keys = Vec::new();
    for (at, scores) in scores.iter().enumerate() {
        for member in 0..scores.len() {
            let species = genus.add(&format!("{at}-{member}"), &plain(at * 10 + 1, "TANH"));
            if member == 0 {
                keys.push(species.key.clone());
            }
        }
    }
    genus.measure(&scores.concat()).expect("statistics");
    let given = genus.places(places, least);
    let all: u64 = given.iter().map(|&(_, places)| places).sum();
    assert!(all <= places, "{all} of {places} places");
    let own = |key| given.iter().find(|&&(species, _)| species == key);
    keys.iter()
        .map(|key| own(key.as_str()).map_or(0, |&(_, places)| places))
        .collect()
}

/// The first three species of [`places`], by where they stand there.
fn in_order_of_keys() -> Vec<usize> {
    let mut species = vec![0, 1, 2];
    species.sort_by_key(|at| plain(at * 10 + 1, "TANH").likeness().key());
    species
}

#[test]
fn places_go_by_the_mean_score_after_the_least_of_each() {
    assert_eq!(places(&[&[3.0, 3.0], &[1.0]], 10, 1), [7, 3]);
    assert_eq!(places(&[&[3.0], &[1.0]], 8, 0), [6, 2]);
    // The best member does not count for more than the mean.
    assert_eq!(places(&[&[5.0, 1.0], &[3.0, 3.0]], 10, 1), [5, 5]);
}

#[test]
fn a_species_of_no_worth_gets_only_the_least() {
    assert_eq!(places(&[&[-5.0], &[1.0], &[1.0]], 11, 1), [1, 5, 5]);
    assert_eq!(places(&[&[f64::NAN], &[2.0]], 6, 1), [1, 5]);
}

#[test]
fn places_go_evenly_when_no_species_has_a_score_above_0() {
    // The keys that come first get the odd ones.
    let last = *in_order_of_keys().last().expect("three species");
    let mut expected = [4, 4, 4];
    expected[last] = 3;
    for score in [0.0, -1.0, f64::NAN] {
        let even = places(&[&[score], &[score], &[score]], 11, 1);
        assert_eq!(even, expected, "{score}");
    }
}

#[test]
fn what_is_left_over_goes_to_those_who_miss_the_most() {
    // Due are 1.25, 2.5 and 6.25 places.
    assert_eq!(places(&[&[1.0], &[2.0], &[5.0]], 10, 0), [1, 3, 6]);
}

#[test]
fn species_take_turns_when_there_are_too_few_places() {
    let scores: [&[f64]; 3] = [&[1.0], &[50.0], &[3.0]];
    assert_eq!(places(&scores, 0, 1), [0, 0, 0]);
    assert_eq!(places(&scores, 6, 2), [2, 2, 2]);
    let two = places(&scores, 2, 1);
    let mut sorted = two.clone();
    sorted.sort_unstable();
    assert_eq!(sorted, [0, 1, 1]);
    let four = places(&scores, 4, 3);
    let more = four.iter().position(|&places| places == 2);
    // The key that comes first gets the odd one, whatever its score.
    assert_eq!(more, Some(in_order_of_keys()[0]));
    assert!(Genus::default().places(5, 1).is_empty());
}
