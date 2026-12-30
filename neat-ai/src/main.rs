//! `neat_ai`, the program installed beside `libneat_ai`.
//!
//! Discovery works on the GPU in a process of its own, because a driver that
//! crashes takes its process with it. The library starts this program for that.

use std::error::Error;

fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    Ok(neat_ai_discovery::gpu_worker::run(
        std::env::args().skip(1),
    )?)
}
