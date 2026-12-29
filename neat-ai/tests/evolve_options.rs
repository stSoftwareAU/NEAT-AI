//! The options of an evolution run, held to what the TypeScript package made of
//! them (NEAT-AI#4494).
//!
//! `test/fixtures/evolution/options/cases.json` was written by the TypeScript
//! code while it still did this work. Where Rust means to answer otherwise,
//! [`Recorded::meant`] says so and why.

use std::collections::BTreeMap;
use std::path::Path;

use neat_ai::Error;
use neat_ai::options::{Environment, Host, Value, resolve, seed};
use neat_core::js_json::{JsonObject, JsonValue};

type Settings = BTreeMap<String, JsonValue>;

struct Recorded {
    host: Host,
    draws: Vec<f64>,
    usual: Settings,
    cases: Vec<Case>,
}

struct Case {
    name: String,
    /// The one setting that the case gives, when it gives only one.
    path: Option<String>,
    given: JsonValue,
    env: Environment,
    answer: JsonValue,
}

#[derive(Debug, PartialEq)]
enum Outcome {
    Settings(Settings, Vec<String>),
    Refused {
        message: String,
        code: Option<String>,
    },
}

fn object(json: &JsonValue) -> &JsonObject {
    json.as_object().expect("an object")
}

fn text(json: &JsonValue) -> String {
    json.as_str().expect("text").to_string()
}

fn one(name: &str, value: JsonValue) -> JsonValue {
    JsonValue::Object(JsonObject::from_pairs([(name.to_string(), value)]))
}

/// `{a: {b: value}}` for `a.b`.
fn nested(path: &str, value: JsonValue) -> JsonValue {
    path.rsplit('.').fold(value, |inner, name| one(name, inner))
}

fn recorded() -> Recorded {
    let path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../test/fixtures/evolution/options/cases.json");
    let json = std::fs::read_to_string(path).expect("the recorded cases are readable");
    let json = JsonValue::parse(&json).expect("the recorded cases are JSON");
    let file = object(&json);
    let field = |name: &str| file.get(name).expect("the file has every part");
    let host = object(field("host"));
    let singles = object(field("singles")).iter().flat_map(|(path, rows)| {
        let rows = rows.as_array().expect("a list of values").iter();
        rows.map(move |row| {
            let [value, answer] = row.as_array().expect("a pair") else {
                panic!("a value and its answer");
            };
            let mut shown = String::new();
            value.write(&mut shown);
            Case {
                name: format!("{path} = {shown}"),
                path: Some(path.to_string()),
                given: nested(path, value.clone()),
                env: Environment::default(),
                answer: answer.clone(),
            }
        })
    });
    let combinations = field("combinations").as_array().expect("a list of cases");
    let combinations = combinations.iter().map(|case| {
        let case = object(case);
        let field = |name: &str| case.get(name).expect("a case has every part");
        let env = object(field("env")).iter();
        Case {
            name: text(field("name")),
            path: None,
            given: field("options").clone(),
            env: env
                .map(|(name, value)| (name.to_string(), text(value)))
                .collect(),
            answer: field("answer").clone(),
        }
    });
    let draws = host.get("draws").and_then(JsonValue::as_array);
    Recorded {
        host: Host {
            cores: host
                .get("cores")
                .and_then(JsonValue::as_number)
                .expect("cores") as u64,
            ..Host::default()
        },
        draws: draws
            .expect("draws")
            .iter()
            .map(|draw| draw.as_number().expect("a number"))
            .collect(),
        usual: object(field("usual"))
            .iter()
            .map(|(name, value)| (name.to_string(), value.clone()))
            .collect(),
        cases: singles.chain(combinations).collect(),
    }
}

/// `config` with the settings of each group under dotted names.
fn flatten(config: &JsonObject, prefix: &str, flat: &mut Settings) {
    for (name, value) in config.iter() {
        let name = format!("{prefix}{name}");
        match value {
            JsonValue::Object(group) => flatten(group, &format!("{name}."), flat),
            value => {
                flat.insert(name, value.clone());
            }
        }
    }
}

impl Recorded {
    fn answer(&self, given: &JsonValue, env: &Environment) -> Outcome {
        let given = Value::from_json(given);
        let host = Host {
            env: env.clone(),
            ..self.host.clone()
        };
        let mut draws = self.draws.iter().copied();
        let mut random = || draws.next().expect("a run draws no more than was recorded");
        match resolve(&given, &host, &mut random) {
            Ok(resolved) => {
                let mut flat = Settings::new();
                flatten(object(&resolved.config.to_json()), "", &mut flat);
                Outcome::Settings(flat, resolved.warnings)
            }
            Err(Error::Option { why, message }) => Outcome::Refused {
                message,
                code: Some(why.code().to_string()),
            },
            Err(other) => panic!("{other} is not about an option"),
        }
    }

    /// The recorded answer in full: it leaves out what is as usual.
    fn expected(&self, case: &Case) -> Outcome {
        let mut settings = self.usual.clone();
        let mut warnings = Vec::new();
        if let JsonValue::Object(answer) = &case.answer {
            if let Some(message) = answer.get("error") {
                return Outcome::Refused {
                    message: text(message),
                    code: answer.get("code").map(text),
                };
            }
            if let (Some(path), Some(value)) = (&case.path, answer.get("is")) {
                settings.insert(path.clone(), value.clone());
            }
            if let Some(changes) = answer.get("changes") {
                let changes = object(changes).iter();
                settings.extend(changes.map(|(name, value)| (name.to_string(), value.clone())));
            }
            if let Some(told) = answer.get("warnings") {
                warnings.extend(told.as_array().expect("a list").iter().map(text));
            }
        }
        Outcome::Settings(settings, warnings)
    }

    /// What Rust should answer: the recorded answer, but for these.
    fn meant(&self, case: &Case) -> Outcome {
        match self.expected(case) {
            // The activations are still TypeScript's own, so it is TypeScript
            // that knows their names, after Rust has answered.
            Outcome::Refused { message, .. } if message.starts_with("Unknown activation: ") => {
                let name = message.replace("Unknown activation: ", "");
                let mut settings = self.usual.clone();
                settings.insert(
                    "squashBudget.fixedOutputSquash".to_string(),
                    JsonValue::String(name),
                );
                Outcome::Settings(settings, Vec::new())
            }
            // Every refusal of an option now says what kind it is.
            Outcome::Refused { message, code } => {
                let mode = message.starts_with("MCMC mcmcAdvantageMode");
                let kind = if mode { "OUT_OF_RANGE" } else { "OTHER" };
                Outcome::Refused {
                    message,
                    code: code.or_else(|| Some(kind.to_string())),
                }
            }
            Outcome::Settings(mut settings, warnings) => {
                // A folder of `null` is no folder.
                settings.retain(|_, value| *value != JsonValue::Null);
                // A switch is on or off. It used to stay whatever was given,
                // which some of its readers then took for on and some for off.
                for (name, usual) in &self.usual {
                    let given = &settings[name];
                    if matches!(usual, JsonValue::Bool(_)) && !matches!(given, JsonValue::Bool(_)) {
                        let on = given.is_truthy();
                        settings.insert(name.clone(), JsonValue::Bool(on));
                        if name == "feedbackLoop" {
                            settings
                                .insert("disableRandomSamples".to_string(), JsonValue::Bool(on));
                        }
                    }
                }
                // `undefined` is the same as leaving the setting out, for this
                // one too.
                if case.name == "the environment gives analysis memory beside other settings" {
                    let budget = JsonValue::Number(700.0);
                    settings.insert("memory.maxAnalysisMemoryMb".to_string(), budget);
                }
                Outcome::Settings(settings, warnings)
            }
        }
    }
}

#[test]
fn every_option_means_what_it_meant_in_typescript() {
    let recorded = recorded();
    assert!(recorded.cases.len() > 3_000, "every case was read");
    let mut wrong = Vec::new();
    for case in &recorded.cases {
        let expected = recorded.meant(case);
        let answer = recorded.answer(&case.given, &case.env);
        if answer != expected {
            wrong.push(format!("{}: {}", case.name, difference(&answer, &expected)));
        }
    }
    assert!(wrong.is_empty(), "{}\n{}", wrong.len(), wrong.join("\n"));
}

/// Only what is not the same, because there are some 200 settings.
fn difference(answer: &Outcome, expected: &Outcome) -> String {
    let (Outcome::Settings(ours, told), Outcome::Settings(theirs, warnings)) = (answer, expected)
    else {
        let short = |outcome: &Outcome| match outcome {
            Outcome::Settings(..) => "accepted".to_string(),
            refused => format!("{refused:?}"),
        };
        return format!("{} instead of {}", short(answer), short(expected));
    };
    let mut different: Vec<_> = ours.keys().chain(theirs.keys()).collect();
    different.sort();
    different.dedup();
    different.retain(|name| ours.get(*name) != theirs.get(*name));
    let mut lines: Vec<_> = different
        .into_iter()
        .map(|name| {
            format!(
                "{name} {:?} instead of {:?}",
                ours.get(name),
                theirs.get(name)
            )
        })
        .collect();
    if told != warnings {
        lines.push(format!("warnings {told:?} instead of {warnings:?}"));
    }
    lines.join(", ")
}

#[test]
fn a_seed_is_checked_before_anything_is_drawn() {
    let seed = |json: &str| {
        let json = JsonValue::parse(json).expect("the text is JSON");
        seed(&Value::from_json(&json)).map_err(|error| error.to_string())
    };
    assert_eq!(seed("{}"), Ok(None));
    assert_eq!(seed(r#"{"seed":null}"#), Ok(None));
    assert_eq!(seed(r#"{"seed":" 0x10 "}"#), Ok(Some(16.0)));
    assert_eq!(seed(r#"{"seed":1.5}"#), Ok(Some(1.5)));
    let below = Err("Seed must be at least 0, got: -1".to_string());
    assert_eq!(seed(r#"{"seed":-1}"#), below);
    let gone = seed(r#"{"seed":-1,"sparseRatio":null}"#).unwrap_err();
    assert!(gone.starts_with("sparseRatio: "), "{gone}");
}

#[test]
fn parents_are_chosen_as_asked_or_by_chance() {
    let selection = |json: &str, draw: f64| {
        let json = JsonValue::parse(json).expect("the text is JSON");
        let host = Host {
            cores: 1,
            ..Host::default()
        };
        resolve(&Value::from_json(&json), &host, &mut || draw)
            .map(|resolved| resolved.config.selection)
            .map_err(|error| error.to_string())
    };
    for (draw, name) in [
        (0.0, "FITNESS_PROPORTIONATE"),
        (0.33, "TOURNAMENT"),
        (0.66, "POWER"),
        (0.99, "POWER"),
    ] {
        assert_eq!(selection("{}", draw).as_deref(), Ok(name), "{draw}");
    }
    let asked = selection(r#"{"selection":"TOURNAMENT"}"#, 0.0);
    assert_eq!(asked.as_deref(), Ok("TOURNAMENT"));
    // This used to be accepted, and then fail at the first choice.
    let unknown = selection(r#"{"selection":"ROULETTE"}"#, 0.0);
    assert_eq!(
        unknown.unwrap_err(),
        "selection must be one of FITNESS_PROPORTIONATE, TOURNAMENT, POWER, got: ROULETTE"
    );
}

/// Each option in `docs/EVOLVE_OPTIONS.md` under its dotted name, with the
/// default given there.
fn documented() -> BTreeMap<String, String> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/EVOLVE_OPTIONS.md");
    let page = std::fs::read_to_string(path).expect("the page is readable");
    let (_, tables) = page.split_once("## 🧬 The options").expect("the options");
    let mut group = String::new();
    let mut options = BTreeMap::new();
    for line in tables.lines() {
        if let Some(heading) = line.strip_prefix("## ") {
            group = format!("{}.", heading.replace("Each of ", "").replace('`', ""));
        }
        let mut cells = line.split('|').map(str::trim).skip(1);
        let (Some(option), Some(default)) = (cells.next(), cells.next()) else {
            continue;
        };
        if let Some(name) = option.strip_prefix('`').and_then(|it| it.strip_suffix('`')) {
            options.insert(format!("{group}{name}"), default.to_string());
        }
    }
    options
}

#[test]
fn every_option_is_documented() {
    let given = JsonValue::parse(r#"{"outputRanges":[{}]}"#).expect("the text is JSON");
    let host = Host {
        cores: 6,
        ..Host::default()
    };
    let resolved = resolve(&Value::from_json(&given), &host, &mut || 0.5).expect("all defaults");
    let mut defaults = Settings::new();
    flatten(object(&resolved.config.to_json()), "", &mut defaults);
    // A list has no dotted names, so its one range stands in for them.
    let list = JsonValue::Array(Vec::new());
    let ranges = defaults.insert("outputRanges".to_string(), list);
    let ranges = ranges.expect("the ranges");
    let range = &ranges.as_array().expect("a list")[0];
    flatten(object(range), "outputRanges.", &mut defaults);

    let documented = documented();
    for name in defaults.keys() {
        assert!(documented.contains_key(name), "{name} is not on the page");
    }
    for (name, said) in documented {
        let default = defaults.get(&name);
        if let Some(said) = said.strip_prefix('`').and_then(|it| it.strip_suffix('`')) {
            let said = JsonValue::parse(said).expect("a default is JSON");
            // An empty group has no settings to find.
            let said = Some(said).filter(|said| *said != JsonValue::Object(JsonObject::default()));
            assert_eq!(default, said.as_ref(), "{name}");
        } else {
            // In words: there is none, or it depends on something else.
            assert_eq!(default.is_none(), said == "none", "{name} is {said}");
        }
    }
}
