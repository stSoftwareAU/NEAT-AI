//! The GPU of this machine, which a process of its own works with, because a
//! driver that crashes takes its process with it.

use std::env::consts::{EXE_SUFFIX, OS};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use neat_ai_discovery::{
    check_gpu_available_in_lifecycle_internal as probe,
    open_gpu_process_lifecycle_internal as open_lifecycle,
    teardown_gpu_lifecycle_internal as tear_down,
};
use serde::Deserialize;

use super::log::Level::{Error as Bad, Info, Warn};
use super::search::Journal;
use crate::js_text::trim;

/// The variable that keeps discovery off the GPU.
const SWITCH: &str = "NEAT_AI_DISCOVERY_GPU";

/// How much of a value that makes no sense is repeated, in characters.
const REPEATED: usize = 32;

/// Where a search has its GPU from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Gpu {
    /// A process that the search starts itself. Its program is with this file,
    /// which is the library or the program that runs now.
    Beside(PathBuf),
    /// The lifecycle of a process that the caller of the search takes care of.
    Lifecycle(u64),
    /// There is none, for this reason.
    Missing(String),
}

/// A lifecycle to work with. One that the search opened ends with it.
#[derive(Debug)]
pub(super) struct Opened<'a> {
    pub(super) lifecycle: u64,
    /// Where to say that it did not end well. The lifecycle of someone else has
    /// none, and stays open.
    own: Option<&'a Journal>,
}

/// What a process on the GPU says about it.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Answer {
    success: bool,
    gpu_available: bool,
    reason: Option<String>,
    error: Option<String>,
}

impl Gpu {
    /// Gets the GPU ready, or says why there is none.
    pub(super) fn open<'a>(&self, journal: &'a Journal) -> Result<Opened<'a>, String> {
        let library = match self {
            Self::Beside(library) => library,
            Self::Lifecycle(lifecycle) => {
                return Ok(Opened {
                    lifecycle: *lifecycle,
                    own: None,
                });
            }
            Self::Missing(reason) => return Err(reason.clone()),
        };
        if let Some(reason) = disabled() {
            return Err(reason);
        }
        if FOUND.get().is_none() {
            let found = look(library).map_err(|detail| {
                journal.say(
                    Warn,
                    format!(
                        "⚠️  No GPU detected ({detail}). Discovery analysis is GPU-only, so it will \
                         yield no proposals on this worker; evolution continues."
                    ),
                );
                format!("GPU adapter not available: {detail}")
            })?;
            let with = found.map_or_else(String::new, |found| format!(" via {found}"));
            journal.say(Info, format!("✅ GPU acceleration enabled{with}."));
        }
        let own = Some(journal);
        let lifecycle = start(library)?;
        Ok(Opened { lifecycle, own })
    }
}

impl Drop for Opened<'_> {
    fn drop(&mut self) {
        let Some(journal) = self.own else { return };
        if let Err(cause) = end(self.lifecycle) {
            let text = format!("Discovery native GPU teardown failed: {cause}");
            journal.say(Bad, text);
        }
    }
}

/// How this process reaches its GPU, once it has seen one. A GPU stays, so one
/// look is enough. While there is none, each search looks again.
static FOUND: OnceLock<Option<&'static str>> = OnceLock::new();

/// Answers with the name of what reaches the GPU, if it is known, or with why
/// there is no GPU. The program that looks is beside `library`.
pub fn find(library: &Path) -> Result<Option<&'static str>, String> {
    disabled().map_or_else(|| look(library), Err)
}

fn look(library: &Path) -> Result<Option<&'static str>, String> {
    if let Some(found) = FOUND.get() {
        return Ok(*found);
    }
    let lifecycle = start(library)?;
    let answer = probe(lifecycle).map_err(|cause| cause.to_string());
    // What it answered counts, however it ends.
    let _ = end(lifecycle);
    let answer: Answer = read(&answer?)?;
    if !(answer.success && answer.gpu_available) {
        let detail = answer.error.or(answer.reason);
        return Err(detail.unwrap_or_else(|| "no usable GPU detected".to_string()));
    }
    Ok(*FOUND.get_or_init(|| match OS {
        "linux" => Some("Vulkan"),
        "macos" => Some("Metal"),
        "windows" => Some("Dx12"),
        _ => None,
    }))
}

fn start(library: &Path) -> Result<u64, String> {
    open_lifecycle(&program(library)?).map_err(|cause| cause.to_string())
}

/// Ends all that a lifecycle still does, without waiting for it.
fn end(lifecycle: u64) -> Result<(), String> {
    let answer: Answer = read(&tear_down(lifecycle, 0).map_err(|cause| cause.to_string())?)?;
    match answer.success {
        true => Ok(()),
        false => Err(answer
            .error
            .unwrap_or_else(|| "no reason given".to_string())),
    }
}

fn read(answer: &str) -> Result<Answer, String> {
    serde_json::from_str(answer).map_err(|cause| format!("'{answer}' makes no sense: {cause}"))
}

/// The program that works with the GPU: beside `library`, or where Cargo installs
/// programs when the library is where NEAT-AI installs that.
fn program(library: &Path) -> Result<PathBuf, String> {
    let name = format!("neat_ai{EXE_SUFFIX}");
    let library = library.canonicalize();
    let folder = library.iter().filter_map(|library| library.parent()).next();
    let places = folder.map(|folder| [folder.join(&name), folder.join("../bin").join(&name)]);
    let mut places = places.into_iter().flatten().filter(|place| place.is_file());
    let found = places.find_map(|place| place.canonicalize().ok());
    found.ok_or_else(|| {
        format!(
            "Discovery GPU executable missing: no {name} beside the library. Install both with \
             `./scripts/runlib.sh` in the NEAT-AI repository."
        )
    })
}

/// Why this process may not use the GPU, if it may not.
fn disabled() -> Option<String> {
    refusal(&std::env::var_os(SWITCH)?.to_string_lossy())
}

/// Why `value` keeps discovery off the GPU, if it does. One that makes no sense
/// does too, so that a typo never starts a driver on a host that should not.
fn refusal(value: &str) -> Option<String> {
    let text = trim(value);
    match text.to_lowercase().as_str() {
        "" | "on" | "auto" => None,
        "off" => Some(format!(
            "{SWITCH}={text} disables discovery's GPU probe and GPU-only analysis on this host"
        )),
        _ => {
            let start: String = value.chars().take(REPEATED).collect();
            Some(format!(
                "{SWITCH}={} is not a recognised value (on, auto, off); treating it as off so a \
                 GPU-off host never initialises a GPU driver",
                serde_json::Value::String(start)
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::log::Log;

    #[test]
    fn a_value_that_allows_the_gpu_gives_no_reason() {
        for value in ["", "  ", "on", "auto", " ON ", "Auto\n"] {
            assert_eq!(refusal(value), None, "{value:?}");
        }
    }

    #[test]
    fn off_in_any_case_keeps_discovery_off_the_gpu() {
        for value in ["off", "OFF", " Off "] {
            let reason = refusal(value).expect("a reason");
            let start = format!("NEAT_AI_DISCOVERY_GPU={} disables", value.trim());
            assert!(reason.starts_with(&start), "{reason}");
        }
    }

    #[test]
    fn a_value_that_makes_no_sense_does_so_too_and_is_repeated_up_to_a_point() {
        for value in [
            "bogus", "1", "true", "yes", "0", "false", "no", "none", "disabled",
        ] {
            let reason = refusal(value).expect("a reason");
            let start = format!("NEAT_AI_DISCOVERY_GPU=\"{value}\" is not a recognised value");
            assert!(reason.starts_with(&start), "{reason}");
        }
        let long = refusal(&"é\"".repeat(100)).expect("a reason");
        let start = format!("NEAT_AI_DISCOVERY_GPU=\"{}\" is not", "é\\\"".repeat(16));
        assert!(long.starts_with(&start), "{long}");
    }

    #[test]
    fn the_program_is_beside_the_library_or_where_cargo_puts_programs() {
        let home = tempfile::tempdir().expect("a folder");
        let name = format!("neat_ai{EXE_SUFFIX}");
        let make = |path: &str| {
            let path = home.path().join(path);
            std::fs::create_dir_all(path.parent().expect("a folder")).expect("the folder");
            std::fs::write(&path, "").expect("a file");
            path.canonicalize().expect("the file")
        };
        let library = make("lib/libneat_ai.so");
        let missing = program(&library).expect_err("there is no program");
        assert!(missing.starts_with("Discovery GPU executable missing: no neat_ai"));
        assert!(missing.contains("./scripts/runlib.sh"), "{missing}");

        std::fs::create_dir(home.path().join("lib").join(&name)).expect("no program");
        let installed = make(&format!("bin/{name}"));
        assert_eq!(program(&library), Ok(installed));
        std::fs::remove_dir(home.path().join("lib").join(&name)).expect("it goes");
        let beside = make(&format!("lib/{name}"));
        assert_eq!(program(&library), Ok(beside));
        assert!(program(&home.path().join("lib/other.so")).is_err());
    }

    #[test]
    fn a_gpu_that_cannot_be_had_says_why() {
        let journal = Journal::default();
        let nowhere = tempfile::tempdir().expect("a folder");
        let gpu = Gpu::Beside(nowhere.path().join("libneat_ai.so"));
        let reason = gpu.open(&journal).expect_err("there is no program");
        assert!(reason.contains("GPU adapter not available: Discovery GPU executable missing"));
        let lines = journal.take().lines;
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].level, Warn);
        assert!(
            lines[0]
                .text
                .starts_with("⚠️  No GPU detected (Discovery GPU executable")
        );

        let gpu = Gpu::Missing("none here".to_string());
        assert_eq!(gpu.open(&journal).expect_err("there is none"), "none here");
        assert_eq!(journal.take(), Log::default());
    }

    #[test]
    fn only_a_lifecycle_of_its_own_ends_with_the_search() {
        let journal = Journal::default();
        // Nobody opened it, so ending it would fail.
        let opened = Gpu::Lifecycle(u64::MAX)
            .open(&journal)
            .expect("a lifecycle");
        assert_eq!(opened.lifecycle, u64::MAX);
        drop(opened);
        assert_eq!(journal.take(), Log::default());

        drop(Opened {
            lifecycle: u64::MAX,
            own: Some(&journal),
        });
        let lines = journal.take().lines;
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].level, Bad);
        assert!(
            lines[0]
                .text
                .starts_with("Discovery native GPU teardown failed: ")
        );
    }
}
