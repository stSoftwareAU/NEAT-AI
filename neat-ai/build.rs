//! Keeps `libneat_ai` in memory once it is opened, on Linux.
//!
//! Deno closes a library when the worker that opened it ends. Rust's standard
//! library leaves clean-up code to run as each thread that used it exits, and
//! that is after the close, so without this the thread jumps into code that is
//! no longer there and the whole process dies. The flag is Linux's, and the
//! fault has only been seen there.

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        println!("cargo::rustc-cdylib-link-arg=-Wl,-z,nodelete");
    }
}
