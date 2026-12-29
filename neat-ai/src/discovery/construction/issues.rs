//! Reports of what went wrong, one folder each, for somebody to look into.

use std::fs;
use std::path::PathBuf;

use jiff::Timestamp;
use neat_core::{Creature, JsonValue, ValidationFailure};

use super::workshop::Workshop;
use crate::discovery::log::Level;
use crate::js_text::pretty;

type Files = Vec<(&'static str, String)>;

/// Reports that `operation` on `proposal` turned `base` into `broken`.
pub(super) fn report_broken(
    shop: &mut Workshop,
    broken: &Creature,
    base: &Creature,
    operation: &str,
    proposal: &JsonValue,
    failure: &ValidationFailure,
) {
    let now = Timestamp::now();
    let error = [
        "Validation Error Report",
        "=======================",
        "",
        &format!("Timestamp: {now}"),
        &format!("Discovery ID: {}", shop.id),
        &format!("Operation Type: {operation}"),
        "",
        &format!("Error Name: {}", failure.class),
        &format!("Error Message: {}", failure.message),
    ]
    .join("\n");
    let files = vec![
        ("candidate.json", pretty(proposal)),
        ("original-creature.json", creature_text(base)),
        ("invalid-creature.json", creature_text(broken)),
        ("error.txt", error),
    ];
    let name = format!("{}-{}-{operation}", moment(now), shop.id);
    write(shop, &name, files, ["Validation", "validation"]);
}

/// Reports that `operation` could not use a proposal, for the reason that
/// `kind` names and `details` tell. `message` and `lines` say it in words.
pub(super) fn report_misplaced(
    shop: &mut Workshop,
    base: &Creature,
    operation: &str,
    kind: &str,
    details: JsonValue,
    lines: &[String],
) {
    if shop.issues.is_none() {
        return;
    }
    let now = Timestamp::now();
    let mut error = vec![
        "Discovery Issue Report".to_string(),
        "======================".to_string(),
        String::new(),
        format!("Timestamp: {now}"),
        format!("Discovery ID: {}", shop.id),
        format!("Operation Type: {operation}"),
        format!("Issue Type: {kind}"),
        String::new(),
        "Summary: Candidate is incompatible with forward-pass evaluation ordering.".to_string(),
    ];
    error.extend_from_slice(lines);
    let files = vec![
        ("candidate.json", pretty(&details)),
        ("original-creature.json", creature_text(base)),
        ("error.txt", error.join("\n")),
    ];
    let name = format!("{}-{}-{operation}-{kind}", moment(now), shop.id);
    write(shop, &name, files, ["Discovery", "discovery"]);
}

/// The start of a folder's name, such as `20260102-030405`.
fn moment(now: Timestamp) -> String {
    now.strftime("%Y%m%d-%H%M%S").to_string()
}

fn creature_text(creature: &Creature) -> String {
    let text = creature.to_json().map_err(|cause| cause.to_string());
    let value = text.and_then(|text| JsonValue::parse(&text).map_err(|cause| cause.to_string()));
    match value {
        Ok(value) => pretty(&value),
        // The one thing that cannot be written down is itself worth knowing.
        Err(cause) => cause,
    }
}

fn write(shop: &mut Workshop, name: &str, files: Files, [kind, lower]: [&str; 2]) {
    let Some(folder) = shop.issues else {
        return;
    };
    let folder = folder.join("issues").join(name);
    let id = shop.id;
    match write_files(&folder, files) {
        Ok(()) => shop.log.warn(format!(
            "[Discovery {id}] {kind} issue recorded to: {}",
            folder.display()
        )),
        Err(cause) => shop.log.say(
            Level::Error,
            format!("[Discovery {id}] Failed to record {lower} issue: {cause}"),
        ),
    }
}

fn write_files(folder: &PathBuf, files: Files) -> std::io::Result<()> {
    fs::create_dir_all(folder)?;
    for (name, text) in files {
        fs::write(folder.join(name), text)?;
    }
    Ok(())
}
