//! `neat_ai`, the program installed beside `libneat_ai`.
//!
//! `neat_ai evolve` runs an evolution. Everything else is for discovery, which works on
//! the GPU in a process of its own, because a driver that crashes takes its process with
//! it. The library starts this program for that.

use std::process::ExitCode;

fn main() -> ExitCode {
    let mut words = std::env::args().skip(1).peekable();
    let went = if words.next_if(|word| word == "evolve").is_some() {
        neat_ai::evolve::program::run(words)
    } else {
        neat_ai_discovery::gpu_worker::run(words).map_err(Into::into)
    };
    match went {
        Ok(()) => ExitCode::SUCCESS,
        Err(cause) => {
            eprintln!("neat_ai: {cause}");
            ExitCode::FAILURE
        }
    }
}
