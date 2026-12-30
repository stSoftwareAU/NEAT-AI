use serde_json::{Value, json};

use neat_core::parent_choice::AdvantageShaping;

use super::*;
use crate::options;
use crate::random::Numbers;
use crate::species::Build;

/// Which parents the TypeScript package paired before Issue #4500, and the random
/// numbers that it drew.
const CASES: &str = include_str!("../../../test/fixtures/breed/schedule/cases.json");

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn number(value: &Value) -> f64 {
    value.as_f64().expect("a number")
}

fn count(value: &Value) -> usize {
    value.as_u64().expect("a whole number") as usize
}

fn rules(options: &Value) -> Rules {
    let (gating, pressure) = (
        &options["compatibilityGating"],
        &options["selectionPressure"],
    );
    let advantage = &options["advantage"];
    let options_of = |shaping| {
        Fitness::Advantage(AdvantageOptions {
            min_cohort_size: count(&advantage["minCohortSize"]),
            shaping,
        })
    };
    Rules {
        selection: match options["selection"]["name"].as_str() {
            Some("POWER") => Selection::Power,
            Some("TOURNAMENT") => Selection::Tournament,
            _ => Selection::FitnessProportionate,
        },
        pressure: SelectionPressure {
            power: number(&pressure["power"]),
            tournament_size: count(&pressure["tournamentSize"]) as u64,
            tournament_probability: number(&pressure["tournamentProbability"]),
            adaptive_tournament: pressure["adaptiveTournament"] == true,
            adaptive_tournament_min_size: count(&pressure["adaptiveTournamentMinSize"]) as u64,
            adaptive_tournament_sqrt_exponent: number(&pressure["adaptiveTournamentSqrtExponent"]),
            adaptive_tournament_cap_fraction: number(&pressure["adaptiveTournamentCapFraction"]),
        },
        fitness: match advantage["mode"].as_str() {
            Some("groupRelative") => options_of(AdvantageShaping::ZScore {
                eps: number(&advantage["eps"]),
                clip: number(&advantage["clip"]),
            }),
            Some("rankShaped") => options_of(AdvantageShaping::CentredRank),
            _ if options["fitnessSharing"] == true => Fitness::Shared,
            _ => Fitness::Score,
        },
        global_rate: number(&options["globalBreedingRate"]),
        diversity_rate: number(&options["diversityBreedingRate"]),
        gating: CompatibilityGating {
            enabled: gating["enabled"] == true,
            power: number(&gating["power"]),
            max_draws: count(&gating["maxDraws"]) as u64,
        },
    }
}

/// A creature of one output, with a synapse to and from each hidden neuron.
fn build(candidate: &Value) -> Build {
    let hidden = list(&candidate["hidden"]).len();
    let squash = candidate["squash"].as_str().unwrap_or("TANH");
    Build {
        neurons: hidden + 1,
        outputs: 1,
        synapses: 2 * hidden,
        squashes: vec![(squash.to_string(), hidden), ("IDENTITY".to_string(), 1)],
    }
}

fn candidates(given: &[Value]) -> Candidates {
    let score = |candidate: &Value| candidate["score"].as_f64().unwrap_or(f64::NAN);
    let earlier = given.iter().enumerate();
    let mut hidden = Hidden::default();
    for candidate in given {
        let first = hidden.uuids.len();
        let uuids = list(&candidate["hidden"]).iter();
        let uuids = uuids.filter_map(|uuid| Some(uuid.as_str()?.to_string()));
        hidden.uuids.extend(uuids);
        hidden.neurons.push((first..hidden.uuids.len()).collect());
    }
    Candidates {
        scores: given.iter().map(score).collect(),
        earlier: earlier
            .filter_map(|(place, candidate)| Some((place, candidate["tagged"].as_f64()?)))
            .collect(),
        hidden,
    }
}

fn genus(given: &[Value], measured: usize) -> Genus {
    let mut genus = Genus::default();
    let scores = candidates(given).scores;
    for (place, candidate) in given.iter().enumerate() {
        if place == measured {
            genus.measure(&scores[..measured]).expect("statistics");
        }
        genus.add(&place.to_string(), &build(candidate));
    }
    if measured == given.len() {
        genus.measure(&scores).expect("statistics");
    }
    genus
}

/// The pairs that were usable, every father that was tried and what is left of the
/// `draws`.
fn replay(case: &Value) -> (Vec<Pair>, Vec<usize>, usize) {
    let given = list(&case["candidates"]);
    let genus = genus(
        given,
        case["measured"]
            .as_u64()
            .map_or(given.len(), |at| at as usize),
    );
    let places = list(&case["places"]).iter().map(|entry| {
        let species = match entry[0].as_u64() {
            Some(place) => genus.species_of(place as usize).key.clone(),
            None => entry[0].as_str().expect("a key").to_string(),
        };
        (species, count(&entry[1]) as u64)
    });
    let places: Vec<_> = places.collect();
    let mut draws = list(&case["draws"]).iter();
    let random = &mut || number(draws.next().expect("no more draws than before"));
    let children = count(&case["count"]) as u64;
    let rules = rules(&case["options"]);
    let mut breeding =
        Breeding::new(genus, candidates(given), rules, children, &places).expect("a start");
    let (mut pairs, mut tried) = (vec![], vec![]);
    let mut next = breeding.next(random).expect("a pair");
    while let Some(pair) = next {
        tried.push(pair.father);
        next = if given[pair.father]["corrupt"] == true {
            breeding.another(random).expect("a pair")
        } else {
            pairs.push(pair);
            breeding.next(random).expect("a pair")
        };
    }
    (pairs, tried, draws.len())
}

#[test]
fn pairs_are_those_that_typescript_made() {
    let cases: Vec<Value> = serde_json::from_str(CASES).expect("the cases");
    for case in &cases {
        let expected = &case["expected"];
        let pairs = list(&expected["pairs"]).iter().map(|pair| Pair {
            mother: count(&pair["mother"]),
            father: count(&pair["father"]),
        });
        let tried = list(&expected["tried"]).iter().map(count);
        let expected = (pairs.collect(), tried.collect(), 0);
        assert_eq!(replay(case), expected, "{}", case["name"]);
    }
}

/// A creature with this `score` and these hidden neurons.
fn creature(score: f64, hidden: &[&str]) -> Value {
    json!({"score": score, "hidden": hidden})
}

/// Creatures of one species with these `scores`, none of which is like another.
fn unlike(scores: &[f64]) -> Vec<Value> {
    let creatures = scores.iter().enumerate();
    let creatures = creatures.map(|(place, &score)| creature(score, &[&place.to_string()]));
    creatures.collect()
}

/// Options that nobody set.
const NOT_GIVEN: options::Value = options::Value::Undefined;

/// Rules where only the best breed: they win every choice by score.
fn best() -> Rules {
    let usual = SelectionPressure::read(&NOT_GIVEN).expect("the usual pressure");
    Rules {
        selection: Selection::Power,
        pressure: SelectionPressure {
            power: 1e6,
            ..usual
        },
        fitness: Fitness::Score,
        global_rate: 1.0,
        diversity_rate: 0.0,
        gating: CompatibilityGating::read(&NOT_GIVEN).expect("the usual gate"),
    }
}

fn start(given: &[Value], rules: Rules, count: u64, places: &[(String, u64)]) -> Breeding {
    let genus = genus(given, given.len());
    Breeding::new(genus, candidates(given), rules, count, places).expect("a start")
}

/// Every pair, with a father who can be used when `usable` says so.
fn all(breeding: &mut Breeding, usable: impl Fn(usize) -> bool) -> Vec<Pair> {
    let numbers = Numbers::new(Some(4501));
    let random = &mut || numbers.next();
    let mut pairs = vec![];
    let mut next = breeding.next(random).expect("a pair");
    while let Some(pair) = next {
        next = if usable(pair.father) {
            pairs.push(pair);
            breeding.next(random).expect("a pair")
        } else {
            breeding.another(random).expect("a pair")
        };
    }
    pairs
}

fn pairs(given: &[Value], rules: Rules, count: u64) -> Vec<Pair> {
    all(&mut start(given, rules, count, &[]), |_| true)
}

/// The average place of the mothers. The best creature has place 0.
fn mean_mother(rules: Rules) -> f64 {
    let scores: Vec<_> = (0..10).map(|place| f64::from(100 - place)).collect();
    let pairs = pairs(&unlike(&scores), rules, 1000);
    pairs.iter().map(|pair| pair.mother as f64).sum::<f64>() / pairs.len() as f64
}

#[test]
fn nobody_breeds_with_themselves() {
    let given = unlike(&[3.0, 2.0, 1.0]);
    for selection in [
        Selection::Power,
        Selection::FitnessProportionate,
        Selection::Tournament,
    ] {
        for global_rate in [0.0, 1.0] {
            let rules = Rules {
                selection,
                global_rate,
                ..best()
            };
            let pairs = pairs(&given, rules, 50);
            assert_eq!(pairs.len(), 50);
            assert!(pairs.iter().all(|pair| pair.mother != pair.father));
        }
    }
    assert_eq!(pairs(&given[..1], best(), 5), []);
}

#[test]
fn the_same_random_numbers_give_the_same_pairs() {
    let given = unlike(&[3.0, 1.0, 2.0, 5.0, 4.0]);
    let rules = || Rules {
        selection: Selection::FitnessProportionate,
        global_rate: 0.5,
        diversity_rate: 0.5,
        ..best()
    };
    assert_eq!(pairs(&given, rules(), 50), pairs(&given, rules(), 50));
}

#[test]
fn the_pressure_says_how_far_the_best_are_favoured() {
    let tournament = |tournament_size, adaptive_tournament| Rules {
        selection: Selection::Tournament,
        pressure: SelectionPressure {
            tournament_size,
            tournament_probability: 1.0,
            adaptive_tournament,
            adaptive_tournament_min_size: 10,
            ..best().pressure
        },
        ..best()
    };
    assert_eq!(mean_mother(best()), 0.0);
    // In a tournament someone may be entered more than once.
    assert!(mean_mother(tournament(10, false)) < 1.0);
    let anyone = mean_mother(tournament(1, false));
    assert!((4.0..5.0).contains(&anyone), "{anyone}");
    // One that grows does not go by the fixed size.
    assert!(mean_mother(tournament(1, true)) < 1.0);
}

#[test]
fn the_best_are_favoured_by_score_when_that_is_asked_for() {
    let rules = Rules {
        selection: Selection::FitnessProportionate,
        ..best()
    };
    let pairs = pairs(&unlike(&[98.0, 1.0, 1.0]), rules, 1000);
    let first = pairs.iter().filter(|pair| pair.mother == 0).count();
    assert!((950..1000).contains(&first), "{first}");
}

#[test]
fn a_creature_without_a_score_goes_by_its_earlier_one() {
    let given = [
        creature(1.0, &["a"]),
        json!({"score": null, "tagged": 9, "hidden": ["b"]}),
        json!({"score": 2, "tagged": 99, "hidden": ["c"]}),
        json!({"score": null, "hidden": ["d"]}),
    ];
    let pairs = pairs(&given, best(), 20);
    let expected = Pair {
        mother: 1,
        father: 2,
    };
    assert_eq!(pairs, [expected; 20]);
}

/// Twelve hidden neurons are another span than one.
const LARGE: [&str; 12] = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];

/// Four small ones with the best scores, and one large one.
fn two_species() -> Vec<Value> {
    let mut given = unlike(&[8.0, 7.0, 6.0, 5.0]);
    given.push(creature(4.0, &LARGE));
    given
}

#[test]
fn each_species_provides_its_own_mothers_up_to_the_count() {
    let given = two_species();
    let genus = genus(&given, given.len());
    let key = |place| genus.species_of(place).key.clone();
    let places = |small, large| [(key(0), small), (key(4), large)];
    let mothers = |places: &[(String, u64)]| {
        let pairs = all(&mut start(&given, best(), 6, places), |_| true);
        let mothers = pairs.iter().map(|pair| pair.mother);
        mothers.collect::<Vec<_>>()
    };
    assert_eq!(mothers(&places(2, 4)), [0, 0, 4, 4, 4, 4]);
    // What the species leave comes from everyone, and more places give no more.
    assert_eq!(mothers(&places(1, 2)), [0, 4, 4, 0, 0, 0]);
    assert_eq!(mothers(&places(133, 133)), [0; 6]);
    assert_eq!(mothers(&places(0, 0)), [0; 6]);
}

#[test]
fn a_father_is_of_the_mothers_species_or_the_closest() {
    let given = two_species();
    let rules = Rules {
        global_rate: 0.0,
        ..best()
    };
    let key = |place| genus(&given, given.len()).species_of(place).key.clone();
    let places = [(key(0), 1), (key(4), 1)];
    let pairs = all(&mut start(&given, rules, 2, &places), |_| true);
    let fathers: Vec<_> = pairs
        .iter()
        .map(|pair| (pair.mother, pair.father))
        .collect();
    assert_eq!(fathers, [(0, 1), (4, 0)]);
}

#[test]
fn mothers_go_by_what_the_fitness_asks_for() {
    // 8 shared by four is less than 4 for one alone.
    let shared = Rules {
        fitness: Fitness::Shared,
        ..best()
    };
    assert_eq!(pairs(&two_species(), shared, 1)[0].mother, 4);

    // Two share the best score of their species, so neither is as far ahead.
    let mut given = unlike(&[100.0, 100.0, 98.0]);
    given.extend([1.0, 0.0, 0.0].map(|score| creature(score, &LARGE)));
    for shaping in [
        AdvantageShaping::ZScore {
            eps: 1e-6,
            clip: 0.0,
        },
        AdvantageShaping::CentredRank,
    ] {
        let advantage = |min_cohort_size| Rules {
            fitness: Fitness::Advantage(AdvantageOptions {
                min_cohort_size,
                shaping,
            }),
            ..best()
        };
        let mother = |smallest| pairs(&given, advantage(smallest), 1)[0].mother;
        assert_eq!(mother(9), 0, "too few to compare with: by score");
        assert_eq!(mother(2), 3, "the furthest ahead of its species");
    }
}

#[test]
fn the_settings_say_what_mothers_are_compared_by() {
    let of = |mode: &str, enabled| {
        let mcmc = Mcmc {
            mcmc_advantage_mode: mode.into(),
            advantage_eps: 0.5,
            advantage_clip: 3.0,
            min_cohort_size: 7,
            ..Mcmc::read(&NOT_GIVEN).expect("the usual ones")
        };
        let sharing = FitnessSharing::read(&NOT_GIVEN).expect("the usual sharing");
        Fitness::of(&mcmc, &FitnessSharing { enabled, ..sharing })
    };
    let advantage = |shaping| {
        Fitness::Advantage(AdvantageOptions {
            min_cohort_size: 7,
            shaping,
        })
    };
    assert_eq!(of("raw", false), Fitness::Score);
    assert_eq!(of("raw", true), Fitness::Shared);
    for sharing in [false, true] {
        let z_score = AdvantageShaping::ZScore {
            eps: 0.5,
            clip: 3.0,
        };
        assert_eq!(of("groupRelative", sharing), advantage(z_score));
        assert_eq!(
            of("rankShaped", sharing),
            advantage(AdvantageShaping::CentredRank)
        );
    }
}

#[test]
fn without_a_gate_the_father_is_the_least_like_the_mother() {
    let given = [
        creature(3.0, &["a", "b"]),
        creature(2.0, &["a", "c"]),
        creature(1.0, &["d", "e"]),
    ];
    let usual = best().gating;
    // Someone with nothing in common with her is never let through.
    let gate = CompatibilityGating {
        power: 1.0,
        max_draws: 1000,
        ..usual
    };
    let off = CompatibilityGating {
        enabled: false,
        ..usual
    };
    let weightless = CompatibilityGating {
        power: 0.0,
        ..usual
    };
    for (gating, father) in [(off, 2), (weightless, 2), (gate, 1)] {
        let rules = Rules {
            diversity_rate: 1.0,
            gating,
            ..best()
        };
        let expected = Pair { mother: 0, father };
        assert_eq!(pairs(&given, rules, 5), [expected; 5]);
    }
}

#[test]
fn a_father_who_cannot_be_used_makes_way_for_another() {
    let given = unlike(&[5.0, 4.0, 3.0, 2.0, 1.0]);
    let mut breeding = start(&given, best(), 3, &[]);
    let expected = Pair {
        mother: 0,
        father: 2,
    };
    assert_eq!(all(&mut breeding, |father| father != 1), [expected; 3]);
    let mut breeding = start(&given, best(), 3, &[]);
    assert_eq!(all(&mut breeding, |_| false), []);
}

#[test]
fn a_mother_gets_no_more_than_ten_fathers_that_cannot_be_used() {
    let scores: Vec<_> = (0..14).map(|place| f64::from(100 - place)).collect();
    let mut breeding = start(&unlike(&scores), best(), 2, &[]);
    let tried = std::cell::RefCell::new(vec![]);
    let nobody = all(&mut breeding, |father| {
        tried.borrow_mut().push(father);
        false
    });
    assert_eq!(nobody, []);
    let mut tried = tried.into_inner();
    assert_eq!(tried.len(), 20, "ten for each of two mothers");
    tried.truncate(10);
    tried.sort_unstable();
    tried.dedup();
    assert_eq!(tried.len(), 10, "nobody twice for one mother");
}

#[test]
fn scores_must_go_with_the_creatures() {
    let given = unlike(&[1.0, 2.0]);
    let genus = genus(&given, 2);
    let one = candidates(&given[..1]);
    Breeding::new(genus, one, best(), 1, &[]).expect_err("a refusal");
}
