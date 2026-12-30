//! The candidates that discovery makes, against what the TypeScript that this
//! replaced made of the same proposals. Since #4617 a combination makes no change
//! again that another one began with, so two cases warn of a change less often.

mod common;

use std::cell::RefCell;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

use common::{cases, fields, given, number, text};
use neat_ai::discovery::cache_key::{Candidate, build_cache_key};
use neat_ai::discovery::construction::{
    Built, Success, Workshop, is_already_applied, prune_successes,
};
use neat_ai::discovery::log::{Level, Log};
use neat_ai::discovery::success_cache;
use neat_core::{Creature, JsonObject, JsonValue};

fn list<'a>(object: &'a JsonObject, name: &str) -> &'a [JsonValue] {
    let list = given(object, name).and_then(JsonValue::as_array);
    list.unwrap_or_default()
}

fn object<'a>(object: &'a JsonObject, name: &str) -> &'a JsonObject {
    fields(object.get(name).unwrap_or_else(|| panic!("no {name}")))
}

/// `value` as text, with the fields of every object in the order of their names.
fn sorted(value: &JsonValue) -> String {
    match value {
        JsonValue::Object(object) => {
            let fields: BTreeMap<_, _> = object.iter().map(|(k, v)| (k, sorted(v))).collect();
            format!("{fields:?}")
        }
        JsonValue::Array(items) => {
            format!("{:?}", items.iter().map(sorted).collect::<Vec<_>>())
        }
        _ => value.to_string(),
    }
}

fn creature(owner: &JsonObject) -> Creature {
    let file = JsonValue::Object(object(owner, "creature").clone());
    Creature::from_json(&file.to_string()).expect("a creature")
}

fn file(creature: &Creature) -> JsonValue {
    JsonValue::parse(&creature.to_json().expect("text")).expect("JSON")
}

fn read(candidate: &JsonValue) -> Built {
    let candidate = fields(candidate);
    Built {
        creature: creature(candidate),
        change: object(candidate, "change").clone(),
    }
}

/// `made` and `recorded` as text: the creature and the change of each.
fn both(made: &[Built], recorded: &[JsonValue]) -> [Vec<[String; 2]>; 2] {
    let made = made.iter().map(|Built { creature, change }| {
        let change = JsonValue::Object(change.clone());
        [sorted(&file(creature)), sorted(&change)]
    });
    let recorded = recorded.iter().map(|candidate| {
        let part = |name| sorted(fields(candidate).get(name).expect("both parts"));
        [part("creature"), part("change")]
    });
    [made.collect(), recorded.collect()]
}

/// Puts the recorded files in a cache folder.
fn write_cache(folder: &Path, case: &JsonObject) {
    let Some(files) = given(case, "files") else {
        return;
    };
    for (name, entry) in fields(files).iter() {
        let path = folder.join(name);
        fs::create_dir_all(path.parent().expect("a folder")).expect("a folder");
        fs::write(path, entry.to_string()).expect("a cache file");
    }
}

#[test]
fn candidate_construction_application_parity() {
    let cases = cases("candidate-construction");
    let cases = cases.as_array().expect("a list of cases");
    assert!(cases.len() > 90);
    for case in cases.iter().map(fields) {
        let name = text(case, "name");
        let request = object(case, "request");
        let answer = object(case, "answer");
        let recorded = list(answer, "candidates");
        let cache = tempfile::tempdir().expect("a cache folder");
        write_cache(cache.path(), case);

        let uuids = list(request, "uuids").iter().filter_map(JsonValue::as_str);
        let uuids = RefCell::new(uuids);
        let mut shop = Workshop {
            id: match given(request, "discovery") {
                Some(discovery) => text(fields(discovery), "ID"),
                None => given(request, "discoveryID").map_or("", |id| id.as_str().expect("text")),
            },
            issues: None,
            new_uuid: &mut || uuids.borrow_mut().next().expect("a UUID").to_string(),
            random: &mut || unreachable!("{name}: nothing here is repaired at random"),
            log: Log::default(),
        };
        let mut made = None;
        match text(case, "call").trim_start_matches("discovery.") {
            "buildCandidates" => {
                let removals = success_cache::successful_removals(cache.path()).expect("removals");
                let singles_only = given(request, "singlesOnly").is_some();
                made = Some(shop.build(
                    &creature(request),
                    object(request, "discovery"),
                    &removals,
                    singles_only,
                ));
            }
            "supplementFromCache" => {
                let entries = success_cache::list(cache.path()).expect("entries");
                let known = list(request, "candidates").iter().map(|candidate| {
                    let candidate = fields(candidate);
                    let key = build_cache_key(&Candidate {
                        change: object(candidate, "change"),
                        creature: object(candidate, "creature"),
                    });
                    key.expect("a key")
                });
                made = Some(shop.supplement(
                    &creature(request),
                    &entries,
                    &HashSet::new(),
                    &known.collect(),
                    number(request.get("most")) as usize,
                ));
            }
            "combineSuccesses" => {
                let successes: Vec<_> = list(request, "candidates").iter().map(read).collect();
                made = Some(shop.combine_successes(&creature(request), &successes));
            }
            "pruneSuccesses" => {
                let successes = list(request, "successes").iter().map(fields);
                let successes = successes.map(|success| Success {
                    change: object(success, "change"),
                    score_delta: number(success.get("scoreDelta")),
                });
                let kept = prune_successes(&successes.collect::<Vec<_>>());
                let recorded = list(answer, "kept").iter();
                let recorded: Vec<_> = recorded.map(|at| number(Some(at)) as usize).collect();
                assert_eq!(kept, recorded, "{name}");
            }
            "isAlreadyApplied" => {
                let applied = is_already_applied(&creature(request), object(request, "entry"));
                let recorded = answer.get("applied").expect("an answer").is_truthy();
                assert_eq!(applied, recorded, "{name}");
            }
            "applyEntry" => {
                let made = shop.apply_entry(&creature(request), object(request, "entry"));
                let made = made.map(|creature| sorted(&file(&creature)));
                assert_eq!(made, given(answer, "creature").map(sorted), "{name}");
            }
            other => panic!("{name} is of an unknown call, {other}"),
        }
        if let Some(made) = made {
            let [made, recorded] = both(&made, recorded);
            assert_eq!(made, recorded, "{name}");
        }
        let lines = shop.log.lines.iter().filter(|l| l.level != Level::Debug);
        let lines: Vec<_> = lines.map(|l| (l.level.as_str(), l.text.as_str())).collect();
        let recorded = list(answer, "lines").iter().map(fields);
        let recorded: Vec<_> = recorded
            .map(|line| (text(line, "level"), text(line, "text")))
            .collect();
        assert_eq!(lines, recorded, "{name}");
        assert_eq!(
            uuids.borrow_mut().next(),
            None,
            "{name}: all UUIDs are used"
        );
    }
}
