//! Holds the passes to what the TypeScript did with the same steps.

use std::cell::Cell;
use std::collections::VecDeque;
use std::iter::zip;

use serde_json::{Value, json};

use super::super::journal::Journal;
use super::*;

/// Steps that take as long as a recorded script says.
struct Script {
    now: Cell<f64>,
    memory: VecDeque<bool>,
    focus: VecDeque<Value>,
    neurons: VecDeque<Value>,
    squashes: VecDeque<Value>,
    removals: usize,
    calls: Vec<Value>,
}

impl Script {
    fn new(case: &Value) -> Self {
        let list = |name: &str| VecDeque::from(items(&case[name]).to_vec());
        Self {
            now: Cell::new(0.0),
            memory: items(&case["heap"])
                .iter()
                .map(|short| *short == true)
                .collect(),
            focus: list("focus"),
            neurons: list("neurons"),
            squashes: list("squash"),
            removals: case["removals"].as_u64().unwrap() as usize,
            calls: vec![],
        }
    }

    /// Moves the clock on. Says whether the step ended in time.
    fn wait(&self, step: &Value, patience: f64) -> bool {
        let took = step["took"].as_f64().unwrap();
        self.now.set(self.now.get() + took.min(patience));
        took <= patience
    }
}

impl Steps for Script {
    fn now(&self) -> f64 {
        self.now.get()
    }

    fn memory_is_short(&mut self) -> bool {
        self.memory.pop_front().unwrap_or(false)
    }

    fn memory(&self) -> String {
        "MEMORY".to_string()
    }

    fn choose(
        &mut self,
        _tried: &HashSet<String>,
        count: usize,
        retry: Option<usize>,
        patience: f64,
    ) -> Result<Timed<Chosen>, Error> {
        self.calls.push(json!(["focus", count, retry]));
        let step = self
            .focus
            .pop_front()
            .unwrap_or(json!({"took": 0, "neurons": []}));
        if !self.wait(&step, patience) {
            return Ok(Timed::LeftBehind);
        }
        if let Some(cause) = step["failed"].as_str() {
            return Err(Error::Analysis(cause.to_string()));
        }
        Ok(Timed::Done(Chosen {
            neurons: items(&step["neurons"])
                .iter()
                .map(Value::to_string)
                .collect(),
            concentration: step["ratio"].as_f64(),
        }))
    }

    fn analyse(
        &mut self,
        neurons: &[String],
        deadline: Option<f64>,
        patience: f64,
    ) -> Result<Timed<Option<analysis::Findings>>, Error> {
        self.calls
            .push(json!(["neurons", numbers(neurons), deadline]));
        let step = self.neurons.pop_front().expect("no more analyses");
        if !self.wait(&step, patience) {
            return Ok(Timed::LeftBehind);
        }
        let found = &step["findings"];
        Ok(Timed::Done((!found.is_null()).then(|| findings(found))))
    }

    fn analyse_squashes(
        &mut self,
        neurons: &[String],
        deadline: f64,
        patience: f64,
    ) -> Result<Timed<squash_analysis::Findings>, Error> {
        self.calls
            .push(json!(["squash", numbers(neurons), deadline]));
        let step = self.squashes.pop_front().expect("no more analyses");
        if !self.wait(&step, patience) {
            return Ok(Timed::LeftBehind);
        }
        Ok(Timed::Done(squash_analysis::Findings {
            better: items(&step["candidates"]).iter().map(better).collect(),
            harmful: items(&step["harmful"]).iter().map(harmful).collect(),
            cut_short: step["cutShort"] == true,
            ..Default::default()
        }))
    }

    fn removals(&mut self) -> Vec<RemovalCandidateJson> {
        let removal = || RemovalCandidateJson {
            neuron_uuid: "unimportant".to_string(),
            total_error: 0.0,
            impact: 0.0,
            mean_activation: 0.0,
            activation_weighted_impact: 0.0,
            incoming_synapses: 0,
            outgoing_synapses: 0,
            reason: "low impact".to_string(),
            expected_error_reduction: Default::default(),
            removal_savings: Default::default(),
        };
        std::iter::repeat_with(removal)
            .take(self.removals)
            .collect()
    }
}

fn items(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn numbers(neurons: &[String]) -> Vec<u64> {
    neurons.iter().map(|uuid| uuid.parse().unwrap()).collect()
}

fn text(value: &Value) -> String {
    value.as_str().unwrap().to_string()
}

fn findings(found: &Value) -> analysis::Findings {
    let pass = |at: usize| {
        let gpu_used = found["gpu"].get(at)?;
        Some(analysis::Pass {
            gpu_used: gpu_used.as_bool(),
            candidates: found["found"][at].as_u64().map(|found| (found as usize, 1)),
        })
    };
    let operations = json!({"operations": [], "expectedCreatureScoreGain": 0});
    let coordinated = serde_json::from_value(operations).unwrap();
    analysis::Findings {
        helpful_synapses: items(&found["synapses"]).iter().map(synapse).collect(),
        harmful_synapse: Some(&found["harmful"])
            .filter(|harmful| !harmful.is_null())
            .map(synapse),
        helpful_neurons: items(&found["neurons"]).iter().map(neuron).collect(),
        coordinated: vec![coordinated; found["coordinated"].as_u64().unwrap() as usize],
        synapses: pass(0),
        neurons: pass(1),
        cut_short: found["cutShort"] == true,
        ..Default::default()
    }
}

fn synapse(synapse: &Value) -> CandidateSynapseJson {
    let mut synapse = synapse.clone();
    for field in [
        "weight",
        "targetNeuronImpact",
        "expectedCreatureErrorReduction",
        "predictionConfidence",
    ] {
        synapse[field] = json!(0);
    }
    synapse["expectedScoreGainConfidenceInterval"] = json!([0, 0]);
    serde_json::from_value(synapse).unwrap()
}

fn neuron(candidate: &Value) -> CandidateNeuronJson {
    let mut neuron = candidate.clone();
    for field in [
        "incomingWeight",
        "outgoingWeight",
        "bias",
        "targetNeuronImpact",
        "expectedCreatureErrorReduction",
        "predictionConfidence",
    ] {
        neuron[field] = json!(0);
    }
    neuron["squash"] = json!("TANH");
    neuron["sourceNeuronUuid"] = candidate["fromNeuronUuid"].clone();
    neuron["targetNeuronUuid"] = candidate["toNeuronUuid"].clone();
    neuron["expectedScoreGainConfidenceInterval"] = json!([0, 0]);
    serde_json::from_value(neuron).unwrap()
}

fn better(squash: &Value) -> BetterSquash {
    let number = |name: &str| squash[name].as_f64().unwrap();
    BetterSquash {
        neuron_uuid: text(&squash["neuronUuid"]),
        previous_squash: text(&squash["previousSquash"]),
        squash: if squash["squash"] == "GELU" {
            "GELU"
        } else {
            "ReLU"
        },
        expected_gain: number("expectedCreatureScoreGain"),
        improved_error: number("improvedError"),
        current_error: number("currentError"),
    }
}

fn harmful(neuron: &Value) -> HarmfulNeuron {
    HarmfulNeuron {
        neuron_uuid: text(&neuron["neuronUuid"]),
        error: 0.0,
        records: neuron["sampleCount"].as_u64().unwrap() as usize,
        average_activation: 0.5,
    }
}

/// What the TypeScript would have answered, had it found this.
fn answer(found: Found, script: Script, journal: &Journal) -> Value {
    let Found { effort, .. } = &found;
    let synapse = |synapse: &CandidateSynapseJson| synapse.from_neuron_uuid.clone();
    let lines = journal.take().lines;
    let lines: Vec<_> = lines
        .iter()
        .map(|line| json!([line.level.as_str(), line.text]))
        .collect();
    json!({
        "outcome": found.outcome.as_str(),
        "synapses": found.synapses.iter().map(synapse).collect::<Vec<_>>(),
        "neurons": found.neurons.iter().map(|neuron| &neuron.source_neuron_uuid).collect::<Vec<_>>(),
        "coordinated": found.coordinated.len(),
        "harmfulSynapse": found.harmful_synapse.as_ref().map(synapse),
        "harmfulNeurons": found.harmful_neurons.iter().map(|neuron| &neuron.neuron_uuid).collect::<Vec<_>>(),
        "squashes": found.squashes.iter().map(|better| &better.neuron_uuid).collect::<Vec<_>>(),
        "removals": found.removals.len(),
        "stats": {
            "neurons": effort.neurons,
            "retries": effort.retries,
            "phase": effort.total,
            "focus": effort.choosing,
            "analysis": effort.analysis,
            "squash": effort.squashes,
        },
        "calls": script.calls,
        "lines": lines,
    })
}

/// Whether `ours` is `theirs`, with 1 and 1.0 being the same.
fn same(ours: &Value, theirs: &Value) -> bool {
    match (ours, theirs) {
        (Value::Array(ours), Value::Array(theirs)) => {
            ours.len() == theirs.len() && zip(ours, theirs).all(|(ours, theirs)| same(ours, theirs))
        }
        (Value::Object(ours), Value::Object(theirs)) => {
            ours.len() == theirs.len()
                && ours
                    .iter()
                    .all(|(name, ours)| theirs.get(name).is_some_and(|theirs| same(ours, theirs)))
        }
        (Value::Number(ours), Value::Number(theirs)) => ours.as_f64() == theirs.as_f64(),
        _ => ours == theirs,
    }
}

#[test]
fn the_passes_go_as_the_typescripts_did() {
    let cases = include_str!("../../../../../test/fixtures/discovery/search/passes.jsonl");
    let cases = cases
        .lines()
        .map(|line| serde_json::from_str(line).unwrap());
    let cases: Vec<Value> = cases.collect();
    assert_eq!(cases.len(), 119);
    let mut wrong = vec![];
    for case in &cases {
        let number = |name: &str| case[name].as_f64().unwrap();
        let journal = Journal::default();
        let passes = Passes {
            voice: Voice {
                journal: &journal,
                id: "abc",
                verbose: case["verbose"] == true,
            },
            footprint: Footprint {
                neurons: number("maxNeurons") as usize,
                chunk: number("chunkSize") as usize,
            },
            degraded: case["degraded"] == true,
            chunk_budget: number("perChunkMaxMs"),
            deadline: number("deadline"),
            grace: number("graceMs"),
        };
        let mut script = Script::new(case);
        let found = passes.run(&mut script).unwrap();
        let ours = answer(found, script, &journal);
        for (part, theirs) in case["answer"].as_object().unwrap() {
            if !same(&ours[part], theirs) {
                wrong.push(format!(
                    "{}, {part}:\n  {}\n  {theirs}",
                    case["name"], ours[part]
                ));
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} wrong:\n{}",
        wrong.len(),
        wrong[..wrong.len().min(6)].join("\n")
    );
}

#[test]
fn a_choice_that_fails_ends_the_passes_with_its_error() {
    let journal = Journal::default();
    let passes = Passes {
        voice: Voice {
            journal: &journal,
            id: "abc",
            verbose: true,
        },
        footprint: Footprint {
            neurons: 4,
            chunk: 2,
        },
        degraded: false,
        chunk_budget: 0.0,
        deadline: 1000.0,
        grace: 500.0,
    };
    let case = json!({"removals": 0, "focus": [{"took": 1, "failed": "no such file"}]});
    let failed = passes.run(&mut Script::new(&case)).err();
    assert_eq!(failed.unwrap().to_string(), "no such file");
    let lines = journal.take().lines;
    let late = |text: &str| text.contains("still running");
    assert!(!lines.iter().any(|line| late(&line.text)), "{lines:?}");
}
