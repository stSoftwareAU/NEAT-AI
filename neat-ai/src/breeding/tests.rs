use serde_json::Value;

use neat_core::parent_choice::AdvantageShaping;

use super::*;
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
