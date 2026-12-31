//! The C functions of `libneat_ai`, for callers that are not Rust.
//!
//! ```text
//! neat_ai_abi_version() -> u32           the version of this contract
//! neat_ai_version() -> *const char       the crate's version, NUL-terminated
//! neat_ai_call(request, len, out) -> i32
//! neat_ai_buffer_free(out)
//! neat_ai_weight_exponent(f64) -> i32
//! ```
//!
//! [`neat_ai_call`] takes and gives JSON in UTF-8, with explicit lengths. It is
//! laid out like NEAT-AI-Backpropagation's library, so one way of calling suits
//! both. The creatures of a call can be on lines of their own: see `calls.rs`.
//! When it returns anything but [`NEAT_AI_OK`], the answer is an object with a
//! `kind` (`invalid`, `file`, `option`, `analysis`, `training`, `data`, `scorer`,
//! `threads`, `overdue` or `panic`), a `message` and more details for some kinds,
//! such as the `path` for `file` and `data`.

use std::any::Any;
use std::ffi::c_char;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::{ptr, slice};

use neat_core::{JsonObject, JsonValue};

use crate::Error;
use crate::calls;
use crate::discovery::weight_exponent::weight_exponent;
use crate::js_text::compact;

/// The version of this contract. It goes up when a released function or call
/// changes meaning or goes away.
pub const NEAT_AI_ABI_VERSION: u32 = 1;

/// The call worked and the answer is what was asked for.
pub const NEAT_AI_OK: i32 = 0;

/// The call failed and the answer says why.
pub const NEAT_AI_FAILED: i32 = 1;

/// There was nowhere to put the answer.
pub const NEAT_AI_NO_ANSWER: i32 = 2;

const VERSION_WITH_NUL: &str = concat!(env!("CARGO_PKG_VERSION"), "\0");

/// Bytes that the library owns until they are given back to
/// [`neat_ai_buffer_free`].
#[repr(C)]
#[derive(Debug)]
pub struct NeatAiBuffer {
    /// `len` bytes of UTF-8, or null when there are none.
    pub data: *mut u8,
    /// How many bytes to read.
    pub len: usize,
    /// For [`neat_ai_buffer_free`] only.
    pub capacity: usize,
}

impl NeatAiBuffer {
    const EMPTY: Self = Self {
        data: ptr::null_mut(),
        len: 0,
        capacity: 0,
    };

    fn holding(text: String) -> Self {
        let mut bytes = std::mem::ManuallyDrop::new(text.into_bytes());
        Self {
            data: bytes.as_mut_ptr(),
            len: bytes.len(),
            capacity: bytes.capacity(),
        }
    }
}

/// The version of this contract, [`NEAT_AI_ABI_VERSION`].
#[unsafe(no_mangle)]
pub extern "C" fn neat_ai_abi_version() -> u32 {
    NEAT_AI_ABI_VERSION
}

/// The crate's version, as text that ends in NUL and is never freed.
#[unsafe(no_mangle)]
pub extern "C" fn neat_ai_version() -> *const c_char {
    VERSION_WITH_NUL.as_ptr().cast()
}

/// Runs the call in the `len` bytes of JSON at `request` and puts the answer in
/// `out`.
///
/// # Safety
///
/// `request` must point to `len` readable bytes, and `out` to a
/// [`NeatAiBuffer`] that may be written to. What `out` held before is not
/// freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn neat_ai_call(
    request: *const u8,
    len: usize,
    out: *mut NeatAiBuffer,
) -> i32 {
    if out.is_null() {
        return NEAT_AI_NO_ANSWER;
    }
    let request = if request.is_null() {
        &[]
    } else {
        // SAFETY: the caller promises `len` readable bytes.
        unsafe { slice::from_raw_parts(request, len) }
    };
    let (status, answer) = match catch_unwind(AssertUnwindSafe(|| call(request))) {
        Ok(Ok(answer)) => (NEAT_AI_OK, answer),
        Ok(Err(error)) => (NEAT_AI_FAILED, describe(&error)),
        Err(panic) => (
            NEAT_AI_FAILED,
            failure("panic", panic_message(panic.as_ref()), vec![]),
        ),
    };
    // SAFETY: `out` is not null, and the caller promises it may be written to.
    unsafe { out.write(NeatAiBuffer::holding(answer)) };
    status
}

/// Frees what [`neat_ai_call`] put in `buffer` and leaves it empty. Null, and a
/// buffer that is already empty, are fine.
///
/// # Safety
///
/// `buffer` must be null or point to a [`NeatAiBuffer`] that [`neat_ai_call`]
/// filled in and that was not changed since.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn neat_ai_buffer_free(buffer: *mut NeatAiBuffer) {
    if buffer.is_null() {
        return;
    }
    // SAFETY: the caller promises that `buffer` is one of ours.
    let held = unsafe { buffer.replace(NeatAiBuffer::EMPTY) };
    if !held.data.is_null() {
        // SAFETY: `holding` took these three from a Vec<u8>, and the caller did
        // not change them.
        drop(unsafe { Vec::from_raw_parts(held.data, held.len, held.capacity) });
    }
}

/// The power of ten that a weight or bias is filed under: see
/// [`weight_exponent`]. `i32::MIN` stands for a value that is not a finite
/// number.
#[unsafe(no_mangle)]
pub extern "C" fn neat_ai_weight_exponent(value: f64) -> i32 {
    if value.is_finite() {
        weight_exponent(value)
    } else {
        i32::MIN
    }
}

fn call(request: &[u8]) -> Result<String, Error> {
    let request = str::from_utf8(request)
        .map_err(|cause| Error::invalid(format!("the request is not UTF-8: {cause}")))?;
    calls::answer(request)
}

/// The JSON that says why a call failed.
pub(crate) fn describe(error: &Error) -> String {
    let text = |text: &str| JsonValue::String(text.to_string());
    let path = |path: &Path| vec![("path", text(&path.to_string_lossy()))];
    let (kind, details) = match error {
        Error::Invalid(_) => ("invalid", vec![]),
        Error::Option { why, .. } => ("option", vec![("why", text(why.code()))]),
        Error::File { path: file, .. } => ("file", path(file)),
        Error::Analysis(_) => ("analysis", vec![]),
        Error::Training(_) => ("training", vec![]),
        Error::Threads(_) => ("threads", vec![]),
        Error::Data {
            why, path: data, ..
        } => {
            let mut details = path(data);
            details.push(("why", text(why.code())));
            ("data", details)
        }
        Error::Scorer {
            why,
            exit_code,
            complaint,
            ..
        } => {
            let code = exit_code.map_or(JsonValue::Null, |code| JsonValue::Number(code.into()));
            let details = vec![
                ("why", text(why.code())),
                ("exitCode", code),
                ("stderr", text(complaint)),
            ];
            ("scorer", details)
        }
    };
    failure(kind, &error.to_string(), details)
}

pub(crate) fn failure(
    kind: &str,
    message: &str,
    details: Vec<(&'static str, JsonValue)>,
) -> String {
    let fields = [("kind", kind), ("message", message)];
    let fields = fields.map(|(name, text)| (name, JsonValue::String(text.to_string())));
    let fields = fields.into_iter().chain(details);
    let fields = fields.map(|(name, value)| (name.to_string(), value));
    compact(&JsonValue::Object(JsonObject::from_pairs(fields)))
}

/// What a panic said.
pub(crate) fn panic_message(panic: &(dyn Any + Send)) -> &str {
    panic
        .downcast_ref::<String>()
        .map(String::as_str)
        .or_else(|| panic.downcast_ref::<&str>().copied())
        .unwrap_or("the library stopped without saying why")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(request: &[u8]) -> (i32, String) {
        let mut out = NeatAiBuffer::EMPTY;
        // SAFETY: the pointer and length are of one slice, and `out` is ours.
        let status = unsafe { neat_ai_call(request.as_ptr(), request.len(), &raw mut out) };
        // SAFETY: the call filled `out` in.
        let answer = unsafe { slice::from_raw_parts(out.data, out.len) }.to_vec();
        // SAFETY: `out` is as the call left it, and then empty.
        unsafe {
            neat_ai_buffer_free(&raw mut out);
            neat_ai_buffer_free(&raw mut out);
        }
        assert!(out.data.is_null());
        (status, String::from_utf8(answer).expect("UTF-8"))
    }

    #[test]
    fn a_call_answers_in_json() {
        let request = br#"{"call":"discovery.cacheKey","creature":{},"change":{"type":"remove-neuron","removalCandidate":{"neuronUuid":"a b"}}}"#;
        let answer = r#"{"key":"v2_remove-neuron_a_b"}"#.to_string();
        assert_eq!(ask(request), (NEAT_AI_OK, answer));
    }

    #[test]
    fn a_bad_request_says_what_is_wrong() {
        for (request, expected) in [
            (&b"\xff"[..], "the request is not UTF-8"),
            (b"{", "the request is not JSON"),
            (b"[]", "the request is not a JSON object"),
            (b"{}", "the request needs text named 'call'"),
            (br#"{"call":"nothing"}"#, "there is no call named 'nothing'"),
            (
                br#"{"call":"discovery.pruneObsolete","cacheDir":"x","ttlMs":-1}"#,
                "the request needs a number of zero or more named 'ttlMs'",
            ),
        ] {
            let (status, answer) = ask(request);
            assert_eq!(status, NEAT_AI_FAILED);
            let start = format!(r#"{{"kind":"invalid","message":"{expected}"#);
            assert!(answer.starts_with(&start), "{answer}");
        }
    }

    #[test]
    fn a_file_error_names_the_file() {
        let request = br#"{"call":"discovery.pruneObsolete","cacheDir":"Cargo.toml","ttlMs":1}"#;
        let (status, answer) = ask(request);
        assert_eq!(status, NEAT_AI_FAILED);
        assert!(answer.starts_with(r#"{"kind":"file","#), "{answer}");
        assert!(answer.ends_with(r#""path":"Cargo.toml"}"#), "{answer}");
    }

    #[test]
    fn a_failure_brings_its_details() {
        use crate::error::{DataFault, ScorerFault};

        let data = Error::Data {
            why: DataFault::Damaged,
            path: "/data/0.bin".into(),
            message: "half a record".to_string(),
        };
        let expected = r#"{"kind":"data","message":"half a record","path":"/data/0.bin","why":"CORRUPT_DATA"}"#;
        assert_eq!(describe(&data), expected);
        let scorer = |exit_code| Error::Scorer {
            why: ScorerFault::Failed,
            message: "it failed".to_string(),
            exit_code,
            complaint: "no memory".to_string(),
        };
        for (code, text) in [(Some(3), "3"), (None, "null")] {
            let expected = format!(
                r#"{{"kind":"scorer","message":"it failed","why":"EXEC_FAILURE","exitCode":{text},"stderr":"no memory"}}"#
            );
            assert_eq!(describe(&scorer(code)), expected);
        }
    }

    #[test]
    fn nowhere_to_answer_and_nothing_to_free_are_safe() {
        // SAFETY: null is allowed for both.
        unsafe {
            assert_eq!(
                neat_ai_call(ptr::null(), 0, ptr::null_mut()),
                NEAT_AI_NO_ANSWER
            );
            neat_ai_buffer_free(ptr::null_mut());
        }
    }

    #[test]
    fn an_exponent_of_no_number_is_marked() {
        assert_eq!(neat_ai_weight_exponent(-0.02), -2);
        assert_eq!(neat_ai_weight_exponent(0.0), -999);
        assert_eq!(neat_ai_weight_exponent(f64::NAN), i32::MIN);
        assert_eq!(neat_ai_weight_exponent(f64::INFINITY), i32::MIN);
    }
}
