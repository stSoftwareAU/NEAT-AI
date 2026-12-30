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

/// Options that TypeScript still had, and what they said to try. Nothing ever did.
const REMOVED_SINCE: [(&str, &str); 2] = [
    ("discoveryReplayMaxPairwise", "pairs"),
    ("discoveryReplayMaxTriples", "triples"),
];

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
            .filter(|(name, _)| REMOVED_SINCE.iter().all(|(removed, _)| name != removed))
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
        for (name, what) in REMOVED_SINCE {
            if object(&case.given).get(name).is_some() {
                return Outcome::Refused {
                    message: format!(
                        "{name}: replay does not try {what} of changes, so this option was \
                         removed from NEAT-AI (Issue #4592); drop the option"
                    ),
                    code: Some("REMOVED_OPTION".to_string()),
                };
            }
        }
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

fn parsed(json: &str) -> JsonValue {
    JsonValue::parse(json).unwrap_or_else(|error| panic!("{json}: {error}"))
}

/// What a machine of 6 cores with these variables makes of `given`: only the
/// settings that are not as usual, and the warnings.
fn changes(given: &JsonValue, env: &[(&str, &str)]) -> Result<(Settings, Vec<String>), String> {
    let settings = |given: &JsonValue, env: &[(&str, &str)]| {
        let env = env.iter();
        let host = Host {
            cores: 6,
            env: env
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .collect(),
            ..Host::default()
        };
        let resolved = resolve(&Value::from_json(given), &host, &mut || 0.5)?;
        let mut flat = Settings::new();
        flatten(object(&resolved.config.to_json()), "", &mut flat);
        Ok((flat, resolved.warnings))
    };
    let failed = |error: Error| error.to_string();
    let (usual, _) = settings(&parsed("{}"), &[]).map_err(failed)?;
    let (mut found, warnings) = settings(given, env).map_err(failed)?;
    assert_eq!(
        found.len(),
        usual.len(),
        "{given:?} added or lost a setting"
    );
    found.retain(|name, value| usual.get(name) != Some(value));
    Ok((found, warnings))
}

/// `json` with every number as the text a command line gives.
fn as_text(json: &JsonValue) -> JsonValue {
    match json {
        JsonValue::Number(number) => JsonValue::String(number.to_string()),
        JsonValue::Object(group) => {
            let settings = group.iter();
            let settings = settings.map(|(name, value)| (name.to_string(), as_text(value)));
            JsonValue::Object(JsonObject::from_pairs(settings))
        }
        JsonValue::Array(list) => JsonValue::Array(list.iter().map(as_text).collect()),
        other => other.clone(),
    }
}

#[test]
fn settings_given_together_are_kept_and_the_others_stay_as_usual() {
    for given in [
        r#"{"adaptiveMutationThresholds":{"medium":25,"large":101,"largeTopologyWeight":0.4}}"#,
        r#"{"adaptiveMutationThresholds":{"medium":50,"large":200}}"#,
        r#"{"biasRegularisation":{"enabled":false,"maxAbsoluteBias":50,"maxBiasChange":5,
            "l2Strength":0.5,"preferSmallChanges":false,"smallChangeScale":0.8}}"#,
        r#"{"weightRegularisation":{"enabled":false,"maxAbsoluteWeight":50,"maxWeightChange":5,
            "l2Strength":0.5,"preferSmallChanges":false,"smallChangeScale":0.8}}"#,
        r#"{"discoveryCache":{"successMaxEntries":2000,"failureMaxEntries":9000,"ttlDays":7,
            "obsoleteTTLDays":3}}"#,
        r#"{"discoveryDiskSpace":{"enabled":false,"minFreeDiskMB":1000,"criticalFreeDiskMB":200}}"#,
        // The two may be the same.
        r#"{"discoveryDiskSpace":{"minFreeDiskMB":300,"criticalFreeDiskMB":300}}"#,
        r#"{"discoveryDiskSpace":{"minFreeDiskMB":0,"criticalFreeDiskMB":0}}"#,
        r#"{"discoveryMinCandidatesPerCategory":{"addNeurons":5,"addSynapses":3,"changeSquash":2,
            "removeLowImpact":10}}"#,
        r#"{"discoveryMinCandidatesPerCategory":{"addNeurons":0,"addSynapses":0,"changeSquash":0,
            "removeLowImpact":0}}"#,
        r#"{"diversityBreedingRate":0.123,"interSpeciesCrossoverThreshold":0.05,
            "compatibilityGating":{"power":2.5}}"#,
        r#"{"fineTunePopulation":{"minPopulationFraction":0.05,"maxPopulationFraction":0.5,
            "basePopulationFraction":0.25,"successRateWindow":20}}"#,
        r#"{"mcmc":{"enabled":true,"initialTemperature":2.5,"minTemperature":0.05,
            "coolingRate":0.95,"targetAcceptanceRate":0.3,"adjustmentRate":0.05,
            "toleranceRate":0.1,"mcmcAdvantageMode":"groupRelative","minCohortSize":8,
            "advantageEps":0.000001,"advantageClip":5}}"#,
        r#"{"memory":{"enabled":false,"warningThreshold":0.6,"criticalThreshold":0.9,
            "nativeBudgetBytes":8589934592}}"#,
        r#"{"outputRanges":[{"min":-0.35,"max":0.35,"penaltyWeight":1},
            {"min":-10,"max":-5,"penaltyWeight":2.5},{"min":0.5,"max":0.5,"penaltyWeight":0}]}"#,
        r#"{"quantumStep":{"minStep":0.001,"maxStep":0.1,"errorScale":5}}"#,
        r#"{"selectionPressure":{"power":8,"tournamentSize":12,"tournamentProbability":0.9,
            "adaptiveTournament":false,"adaptiveTournamentMinSize":4,
            "adaptiveTournamentSqrtExponent":0.75,"adaptiveTournamentCapFraction":0.2}}"#,
        r#"{"structuralWeightScale":0.01,"structuralNewbornGraceRounds":3}"#,
        r#"{"structuralWeightScale":4}"#,
        r#"{"wasmCache":{"maxCachedActivations":256,"compilationCacheSize":50}}"#,
        // Settings of several groups at once.
        r#"{"adaptiveMutationThresholds":{"medium":30,"large":150},"biasRegularisation":
            {"maxAbsoluteBias":50},"discoveryMinCandidatesPerCategory":{"addNeurons":5},
            "fineTunePopulation":{"successRateWindow":5},"plateauDetection":{"enabled":true},
            "quantumStep":{"minStep":0.0001},"weightRegularisation":{"enabled":false}}"#,
        // Settings with no group.
        r#"{"discoverySampleRate":-1,"iterations":500,"mutationRate":0.5,"targetError":0.01,
            "timeoutMinutes":30,"trainPerGen":3,"trainingSampleRate":0.5,"elitism":2,
            "trainingTaskTimeoutMinutes":3}"#,
    ] {
        let given = parsed(given);
        let mut expected = Settings::new();
        flatten(object(&given), "", &mut expected);
        for given in [&given, &as_text(&given)] {
            let (found, warnings) = changes(given, &[]).expect("the settings are accepted");
            assert_eq!(found, expected, "{given:?}");
            assert!(warnings.is_empty(), "{given:?}: {warnings:?}");
        }
    }
}

#[test]
fn settings_that_are_gone_or_unknown_change_nothing() {
    for given in [
        r#"{"crossValidation":{"enabled":true,"folds":2},"dataFuzzing":{"enabled":true},
            "dataQuantisation":{"enabled":true,"inputLevels":2}}"#,
        r#"{"parallelEvaluation":{"maxConcurrentEvaluations":4}}"#,
        r#"{"parallelEvaluation":{},"squashBudget":{}}"#,
    ] {
        let nothing = Ok((Settings::new(), Vec::new()));
        assert_eq!(changes(&parsed(given), &[]), nothing, "{given}");
    }
}

#[test]
fn a_zero_below_nothing_is_nothing() {
    for given in ["-0", r#""-0""#] {
        let given = format!(r#"{{"targetError":{given},"discoverySampleRate":{given}}}"#);
        let (found, _) = changes(&parsed(&given), &[]).expect("zero is accepted");
        for name in ["targetError", "discoverySampleRate"] {
            let zero = found[name].as_number().expect("a number");
            assert_eq!(zero.to_bits(), 0.0_f64.to_bits(), "{name} of {given}");
        }
    }
}

#[test]
fn as_many_workers_run_as_fit_the_memory() {
    let shape = |threads: u32, memory: &str, worker: &str, heap: &str| {
        let given = parsed(&format!(r#"{{"threads":{threads}}}"#));
        let env = [
            ("DISCOVERY_WORKER_ENVELOPE_MB", memory),
            ("DISCOVERY_PER_WORKER_HEAP_CAP_MB", worker),
            ("DISCOVERY_HEAP_SIZE_MB", heap),
        ];
        let (found, warnings) = changes(&given, &env).expect("the machine will do");
        let number = |name: &str| found[name].as_number().expect("a number");
        (
            number("threads"),
            number("workerThreadCap.estimatedMemoryPerWorkerMB"),
            warnings,
        )
    };
    let capped = |from: u32, to: u32, memory: u32, worker: u32| {
        format!(
            "[NEAT-AI] Worker thread count capped from {from} to {to} based on memory budget \
             (maxMemoryMB: {memory}, estimatedMemoryPerWorkerMB: {worker})"
        )
    };
    // The size of one worker counts, not that of the whole process, or one of
    // them would fill the machine.
    for (threads, memory, worker, heap, fit) in [
        (12, 2669, 266, "4096", 10),
        (10, 655, 256, "3072", 2),
        (16, 4413, 315, "5376", 14),
        (12, 1049, 256, "4096", 4),
        (12, 3072, 1024, "", 3),
    ] {
        let told = vec![capped(threads, fit, memory, worker)];
        let found = shape(threads, &memory.to_string(), &worker.to_string(), heap);
        assert_eq!(found.0, f64::from(fit), "{threads} in {memory}");
        assert_eq!((found.1, found.2), (f64::from(worker), told));
        assert!(fit * worker <= memory, "{fit} of {worker} in {memory}");
    }
    let (threads, worker, warnings) = shape(12, "2669", "", "4096");
    assert_eq!((threads, worker), (1.0, 2669.0));
    let [clamped, fitted] = &warnings[..] else {
        panic!("two warnings, not {warnings:?}");
    };
    assert!(clamped.contains("Clamping estimatedMemoryPerWorkerMB from 4096 to 2669"));
    assert_eq!(*fitted, capped(12, 1, 2669, 2669));
}

#[test]
fn heavy_workers_leave_one_thread_where_there_are_more_than_two() {
    for (heavy, threads, fits) in [
        (0, 4, false),
        (1, 1, true),
        (2, 2, true),
        (2, 3, true),
        (3, 3, false),
        (3, 4, true),
        (5, 4, false),
    ] {
        let given = format!(r#"{{"heavyTaskWorkerCount":{heavy},"threads":{threads}}}"#);
        let answer = changes(&parsed(&given), &[]);
        assert_eq!(answer.is_ok(), fits, "{given}: {answer:?}");
    }
}

#[test]
fn a_setting_of_their_own_wins_over_the_environment() {
    let env = [
        ("DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB", "4096"),
        ("DISCOVERY_WORKER_ENVELOPE_MB", "2048"),
        ("DISCOVERY_PER_WORKER_HEAP_CAP_MB", "512"),
    ];
    let of = |given: &str| {
        let (found, _) = changes(&parsed(given), &env).expect("the settings are accepted");
        let number = |name: &str| found.get(name).and_then(JsonValue::as_number);
        [
            number("memory.maxAnalysisMemoryMb"),
            number("workerThreadCap.maxMemoryMB"),
            number("workerThreadCap.estimatedMemoryPerWorkerMB"),
        ]
    };
    assert_eq!(of("{}"), [Some(4096.0), Some(2048.0), Some(512.0)]);
    // The environment fills in what they leave out. None is the usual value,
    // which for a budget is 0: no limit.
    let own = r#"{"memory":{"maxAnalysisMemoryMb":0},"workerThreadCap":{"maxMemoryMB":8192}}"#;
    assert_eq!(of(own), [None, Some(8192.0), Some(512.0)]);
    let own = r#"{"workerThreadCap":{"estimatedMemoryPerWorkerMB":1024}}"#;
    assert_eq!(of(own), [Some(4096.0), Some(2048.0), Some(1024.0)]);
}

#[test]
fn a_blank_output_squash_pins_nothing() {
    let given = parsed(r#"{"squashBudget":{"fixedOutputSquash":"  "}}"#);
    assert_eq!(changes(&given, &[]), Ok((Settings::new(), Vec::new())));
}

#[test]
fn a_budget_of_only_spaces_is_not_set() {
    let env = [("DISCOVERY_ANALYSIS_MEMORY_BUDGET_MB", "   ")];
    let nothing = (Settings::new(), Vec::new());
    assert_eq!(changes(&parsed("{}"), &env), Ok(nothing));
}

#[test]
fn focus_neurons_that_are_no_list_are_refused() {
    let given = parsed(r#"{"discoveryFocusNeuronUUIDs":123}"#);
    let refused = "Discovery focus neuron UUIDs must be an array when provided.";
    assert_eq!(changes(&given, &[]).unwrap_err(), refused);
}

#[test]
fn a_larger_population_trains_more_and_keeps_more() {
    for (population, cost, train) in [
        (2, "MSE", 1.0),
        (3, "MAE", 1.0),
        (4, "HINGE", 1.0),
        (30, "HINGE", 6.0),
        (75, "MSE", 15.0),
        (100, "CROSS_ENTROPY", 20.0),
        (500, "MSE", 100.0),
        // Nobody can tell whether a cost of their own suits training.
        (200, "MY_CUSTOM_COST", 1.0),
    ] {
        let given = format!(r#"{{"populationSize":{population},"costName":"{cost}"}}"#);
        let (found, _) = changes(&parsed(&given), &[]).expect("the settings are accepted");
        let number = |name: &str| found[name].as_number();
        assert_eq!(number("trainPerGen"), Some(train), "{given}");
        let kept = number("wasmCache.maxCachedActivations");
        assert_eq!(kept, Some(f64::from(population * 2)), "{given}");
    }
    let given = r#"{"populationSize":500,"trainPerGen":0,"wasmCache":{"maxCachedActivations":32}}"#;
    let (found, _) = changes(&parsed(given), &[]).expect("the settings are accepted");
    let number = |name: &str| found[name].as_number();
    assert_eq!(number("trainPerGen"), Some(0.0));
    assert_eq!(number("wasmCache.maxCachedActivations"), Some(32.0));
}

#[test]
fn the_scorer_follows_the_options_then_the_environment() {
    let env = [
        ("NEAT_AI_RUST_SCORER_ENABLED", "1"),
        ("NEAT_AI_RUST_SCORER_BINARY_PATH", "/opt/env/rust_scorer"),
        ("NEAT_AI_RUST_SCORER_TIMEOUT_MS", "900"),
    ];
    let path = r#""rustScorer.binaryPath":"/opt/env/rust_scorer""#;
    let from_env = format!(r#"{{"rustScorer.enabled":true,{path},"rustScorer.timeoutMs":900}}"#);
    let own = format!(r#"{{{path},"rustScorer.timeoutMs":1500}}"#);
    for (given, expected) in [
        ("{}", &from_env),
        (r#"{"rustScorer":{"enabled":true}}"#, &from_env),
        (
            r#"{"rustScorer":{"enabled":false,"timeoutMs":"1500"}}"#,
            &own,
        ),
    ] {
        let (found, _) = changes(&parsed(given), &env).expect("the settings are accepted");
        let expected = parsed(expected);
        let expected = object(&expected).iter();
        let expected: Settings = expected
            .map(|(name, it)| (name.to_string(), it.clone()))
            .collect();
        assert_eq!(found, expected, "{given}");
    }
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
