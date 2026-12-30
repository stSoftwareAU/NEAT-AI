//! The calls that run a whole search for structural improvements.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use neat_core::JsonValue;

use super::analysis::{better, coordinated, harmful, neuron, synapse, uuids};
use super::focus::removal;
use super::{Answer, Request, lines, object};
use crate::Error;
use crate::discovery::recording::ChunkSize;
use crate::discovery::search::{Control, Found, Limits, Reached, Search, Usage};

/// The searches that the caller has yet to take its last look at, by the name
/// that it gave them.
static SEARCHES: LazyLock<Mutex<HashMap<String, Arc<Control>>>> = LazyLock::new(Mutex::default);

fn searches<T>(look: impl FnOnce(&mut HashMap<String, Arc<Control>>) -> T) -> T {
    look(&mut SEARCHES.lock().unwrap_or_else(PoisonError::into_inner))
}

/// The line to the search called `run`, which may not have started yet.
pub(super) fn control(run: &str) -> Arc<Control> {
    searches(|searches| Arc::clone(searches.entry(run.to_string()).or_default()))
}

/// Records what a creature does with the training data in `data`, analyses that,
/// and answers with what might help. Times are in milliseconds.
///
/// `run` is the caller's name for it, and `discovery.look` has what it logs. A
/// `hardDeadline`, since 1970, is when all has to end. Without a `gpuLifecycle`,
/// `gpuReason` says why there is none. A list that would be empty is left out of
/// the answer.
pub(super) fn discover(request: &Request) -> Answer {
    let control = control(request.text("run")?);
    control.report(usage(request)?);
    Ok(tell(search(request)?.run(&control)?))
}

/// Tells a search what the process holds by now, and answers with what the
/// search logged since the last look. With `progress`, how much is done and how
/// much there is to do, when that changed.
///
/// With a reason under `stop` the search ends early. `end` says that the search
/// has answered. It has to come, also after a search that failed. While the
/// answer has `running`, a step that the search gave up still runs, and another
/// look has to come after a while: that is what keeps its memory in check.
pub(super) fn look(request: &Request) -> Answer {
    let run = request.text("run")?;
    let control = control(run);
    if request.optional("usage").is_some() {
        control.report(usage(request)?);
    }
    if request.optional("stop").is_some() {
        control.stop(request.text("stop")?);
    }
    let running = control.is_still_running();
    if request.truthy("end") && !running {
        searches(|searches| searches.remove(run));
    }
    let mut answer = vec![("lines", lines(control.take_log()))];
    if let Some((done, all)) = control.take_progress() {
        let progress = [done, all].map(|count| JsonValue::Number(count as f64));
        answer.push(("progress", JsonValue::Array(progress.to_vec())));
    }
    if running {
        answer.push(("running", JsonValue::Bool(true)));
    }
    Ok(answer)
}

pub(super) fn usage(request: &Request) -> Result<Usage, Error> {
    let usage = Request(request.object("usage")?);
    Ok(Usage {
        heap_used: usage.number("heapUsed")?,
        heap: usage.number("heapTotal")?,
        heap_limit: usage.number("heapLimit")?,
        resident: usage.number("rss")?,
        external: usage.number("external")?,
        machine: usage.number("machine")?,
    })
}

pub(super) fn search(request: &Request) -> Result<Search, Error> {
    let memory = Request(request.object("memory")?);
    let hard_deadline = match request.optional("hardDeadline") {
        Some(_) => Some(request.number("hardDeadline")?),
        None => None,
    };
    let gpu = match request.optional("gpuLifecycle") {
        Some(_) => Ok(request.count("gpuLifecycle")? as u64),
        None => Err(request.text("gpuReason")?.to_string()),
    };
    let neurons_first = uuids(request, "neuronsFirst")?;
    Ok(Search {
        creature: Arc::new(request.creature()?),
        id: request.text("id")?.to_string(),
        data: request.path("data")?.to_path_buf(),
        folder: request.path("folder")?.to_path_buf(),
        keep_files: request.truthy("keepFiles"),
        reuse_recording: request.truthy("reuseRecording"),
        sample_rate: request.number("sampleRate")?,
        chunk: ChunkSize {
            batch: request.count("batchSize")?,
            records: request.count("recordsPerChunk")?,
            bytes: request.count("bytesPerChunk")?,
        },
        minimum_coverage: request.number("minimumCoverage")?,
        recording_time: request.number("recordingTime")?,
        analysis_time: request.number("analysisTime")?,
        hard_deadline,
        neurons: request.count("neurons")?,
        neurons_at_a_time: request.count("neuronsAtATime")?,
        time_per_analysis: request.number("timePerAnalysis")?,
        neurons_first: neurons_first.into_iter().map(str::to_string).collect(),
        cost_of_growth: request.number("costOfGrowth")?,
        cost_name: request.text("costName")?.to_string(),
        memory: Limits {
            enabled: memory.truthy("enabled"),
            warning: memory.number("warningThreshold")?,
            critical: memory.number("criticalThreshold")?,
            process: memory.number("nativeBudgetBytes")?,
            analysis_mb: memory.number("maxAnalysisMemoryMb")?,
        },
        gpu,
        verbose: request.truthy("verbose"),
        seed: request.seed(),
    })
}

pub(super) fn tell(found: Found) -> Vec<(&'static str, JsonValue)> {
    let outcome = found.outcome.as_str().to_string();
    let mut answer = vec![("analysisOutcome", JsonValue::String(outcome))];
    let mut list = |name, found: Vec<JsonValue>| {
        if !found.is_empty() {
            answer.push((name, JsonValue::Array(found)));
        }
    };
    let synapses = found.synapses.iter().map(synapse);
    list("addHelpfulSynapses", synapses.collect());
    let neurons = found.neurons.iter().map(neuron);
    list("addHelpfulNeurons", neurons.collect());
    let together = found.coordinated.iter().map(coordinated);
    list("coordinatedStructuralCandidates", together.collect());
    let neurons = found.harmful_neurons.into_iter().map(harmful);
    list("removeHarmfulNeurons", neurons.collect());
    let removals = found.removals.into_iter().map(removal);
    list("removalCandidates", removals.collect());
    let squashes = found.squashes.into_iter().map(better);
    list("candidateSquashes", squashes.collect());
    let harmful = found.harmful_synapse.as_ref().map(synapse);
    answer.extend(harmful.map(|harmful| ("removeHarmfulSynapse", harmful)));
    let reached = found.reached.as_ref().map(coverage);
    answer.extend(reached.map(|coverage| ("recordCoverage", coverage)));
    answer
}

fn coverage(reached: &Reached) -> JsonValue {
    let Reached {
        coverage,
        projected,
        elapsed,
    } = *reached;
    let count = |count: usize| JsonValue::Number(count as f64);
    let known = |number: Option<f64>| number.map_or(JsonValue::Null, JsonValue::Number);
    let speed = coverage.records as f64 / (elapsed / 1000.0);
    object([
        ("filesProcessed", count(coverage.files)),
        ("fileSetSize", count(coverage.file_set)),
        ("totalFiles", count(coverage.all_files)),
        ("recordsProcessed", count(coverage.records)),
        ("coverageFraction", JsonValue::Number(coverage.fraction())),
        ("projectedCoverageFraction", known(projected)),
        (
            "recordsPerSec",
            known(Some(speed).filter(|speed| *speed > 0.0 && speed.is_finite())),
        ),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::recording::coverage::Coverage;
    use crate::discovery::search::Outcome;

    fn ask(call: fn(&Request) -> Answer, request: &str) -> Result<String, Error> {
        let request = JsonValue::parse(request).expect("a request");
        let answer = call(&Request(request.as_object().expect("an object")))?;
        Ok(object(answer).to_string())
    }

    const NOTHING_LOGGED: &str = r#"{"lines":[]}"#;

    /// A search on one sample.
    fn discover_in(folder: &tempfile::TempDir, run: &str) -> Result<String, Error> {
        let data = folder.path().join("data");
        std::fs::create_dir_all(&data).expect("a folder in it");
        std::fs::write(data.join("0.bin"), [0; 8]).expect("a sample");
        let (folder, data) = (folder.path().display(), data.display());
        let request = format!(
            r#"{{
                "run": "{run}", "id": "creature", "data": "{data}", "folder": "{folder}",
                "creature": {{
                    "input": 1, "output": 1,
                    "neurons": [{{"type": "output", "uuid": "output-0", "squash": "IDENTITY", "bias": 0}}],
                    "synapses": [{{"fromUUID": "input-0", "toUUID": "output-0", "weight": 1}}]
                }},
                "sampleRate": 1, "batchSize": 1, "recordsPerChunk": 1, "bytesPerChunk": 1,
                "minimumCoverage": 0, "recordingTime": 1000, "analysisTime": 1000,
                "neurons": 1, "neuronsAtATime": 1, "timePerAnalysis": 0, "neuronsFirst": [],
                "costOfGrowth": 0, "costName": "MSE", "gpuReason": "none here",
                "memory": {{
                    "enabled": false, "warningThreshold": 1, "criticalThreshold": 1,
                    "nativeBudgetBytes": 0, "maxAnalysisMemoryMb": 0
                }},
                "usage": {{
                    "heapUsed": 0, "heapTotal": 0, "heapLimit": 0,
                    "rss": 0, "external": 0, "machine": 0
                }}
            }}"#
        );
        ask(discover, &request)
    }

    #[test]
    fn a_search_that_was_told_to_stop_ends_with_the_reason() {
        let folder = tempfile::tempdir().expect("a folder");
        let told = ask(look, r#"{"run": "stops", "stop": "the worker ends"}"#);
        assert_eq!(told.expect("an answer"), NOTHING_LOGGED);
        let refused = discover_in(&folder, "stops").expect_err("it was told to stop");
        assert_eq!(refused.to_string(), "the worker ends");
    }

    #[test]
    fn the_last_look_forgets_the_search() {
        let folder = tempfile::tempdir().expect("a folder");
        let known = |run| searches(|searches| searches.contains_key(run));
        ask(look, r#"{"run": "ends", "stop": "the worker ends"}"#).expect("an answer");
        assert!(known("ends"));
        ask(look, r#"{"run": "ends", "end": true}"#).expect("an answer");
        assert!(!known("ends"));
        // One by the same name does not hear of the old reason to stop.
        let ended = discover_in(&folder, "ends").map_err(|error| error.to_string());
        assert_ne!(ended, Err("the worker ends".to_string()));
    }

    #[test]
    fn a_search_is_known_until_the_steps_that_it_gave_up_have_ended() {
        let (end, ends) = std::sync::mpsc::channel::<()>();
        let step = std::thread::spawn(move || ends.recv().expect("the test ends the step"));
        control("gave up").look_after(step, Limits::default());
        let last = || ask(look, r#"{"run": "gave up", "end": true}"#).expect("an answer");
        let known = || searches(|searches| searches.contains_key("gave up"));

        assert_eq!(last(), r#"{"lines":[],"running":true}"#);
        assert!(known());

        end.send(()).expect("the step still runs");
        while last() != NOTHING_LOGGED {
            std::thread::yield_now();
        }
        assert!(!known());
    }

    #[test]
    fn an_empty_list_is_left_out_of_the_answer() {
        let nothing = Found {
            outcome: Outcome::Completed,
            ..Found::default()
        };
        let answer = object(tell(nothing)).to_string();
        assert_eq!(answer, r#"{"analysisOutcome":"completed"}"#);
    }

    #[test]
    fn a_short_recording_says_how_far_it_got() {
        let coverage = Coverage {
            records: 30,
            files: 2,
            file_set: 4,
            all_files: 5,
            timed_out: true,
        };
        let part = coverage.fraction();
        let found = |projected, elapsed| Found {
            outcome: Outcome::SkippedRecordCoverage,
            reached: Some(Reached {
                coverage,
                projected,
                elapsed,
            }),
            ..Found::default()
        };
        let answer = |projected: &str, speed: &str| {
            format!(
                r#"{{"analysisOutcome":"skipped-record-coverage","recordCoverage":{{"filesProcessed":2,"fileSetSize":4,"totalFiles":5,"recordsProcessed":30,"coverageFraction":{part},"projectedCoverageFraction":{projected},"recordsPerSec":{speed}}}}}"#
            )
        };
        let known = object(tell(found(Some(0.75), 1500.0))).to_string();
        assert_eq!(known, answer("0.75", "20"));
        // No time went by, so nobody knows how fast it was.
        let unknown = object(tell(found(None, 0.0))).to_string();
        assert_eq!(unknown, answer("null", "null"));
    }
}
