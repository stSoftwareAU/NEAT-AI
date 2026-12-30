//! Says how the best creature of a run came to be, when it is better than the last.

use super::events::Notes;
use super::member::Member;
use crate::Error;
use crate::colour::{Colours, Style};
use crate::js_text::{number, parse_float, to_precision};

/// Says once by what the `fittest` creature rose above the score of `before`, which
/// has these tags.
pub(super) fn say(
    fittest: &mut Member,
    before: &dyn Fn(&str) -> Option<String>,
    notes: &Notes,
) -> Result<(), Error> {
    let score = fittest.tag("score").and_then(parse_float);
    let score = score.ok_or_else(|| Error::invalid("Fittest creature must have a score"))?;
    let was = before("score").as_deref().and_then(parse_float);
    let was = was.ok_or_else(|| Error::invalid("Previous creature must have a score"))?;
    let Some(approach) = fittest.tag("approach").map(str::to_owned) else {
        return Ok(());
    };
    if approach.is_empty() || fittest.tag("approach-logged") == Some(&approach) {
        return Ok(());
    }
    fittest.set_tag("approach-logged", &approach);

    let colours = notes.colours();
    let tag = |name: &str| fittest.tag(name).unwrap_or("unknown");
    let rose = format!("{} to {}", number(score - was), number(score));
    let named = |what: &str, id: &str| {
        let what = colours.paint(Style::Bold, colours.paint(Style::Cyan, what));
        format!("{what} {}", colours.paint(Style::Blue, id))
    };
    let adjusted = fittest.tag("adjusted").unwrap_or("undefined");
    let text = match approach.as_str() {
        "fine" => {
            let restored = before("restored").filter(|restored| !restored.is_empty());
            let restored = restored.map_or_else(String::new, |own| format!("Restored: {own}"));
            format!("Fine tuning increased fitness by {rose} adjusted {adjusted} {restored}")
        }
        "backtrack" => format!("Backtracking increased fitness by {rose} adjusted {adjusted}"),
        "simplified" => format!("Simplifying improved by {rose}"),
        "retry" => format!("Retrying increased fitness by {rose} adjusted {adjusted}"),
        "trained" => {
            let training = named("Training", tag("trainID"));
            format!("{training} increased fitness by {rose}")
        }
        "discovery" | "discovered" | "discovery-replay" => {
            let discovery = named("Discovery", tag("discoveryID"));
            let found = fittest
                .tag("Discovery")
                .or_else(|| fittest.tag("discovery"));
            let found = found.map_or_else(|| colours.paint(Style::Cyan, "unknown"), str::to_owned);
            format!("{discovery} {found} increased fitness by {rose}")
        }
        "compact" => {
            let structure = fittest.creature().structure();
            format!(
                "Compacting increased fitness by {rose} neurons: {} was: {} synapses: {} was: {}",
                structure.neurons.len().saturating_sub(structure.output),
                tag("old-neurons"),
                structure.synapses.len(),
                tag("old-synapses"),
            )
        }
        _ => {
            notes.warn(format!(
                "Unknown approach '{approach}' increased fitness by {rose}"
            ));
            return Ok(());
        }
    };
    notes.info(text);
    Ok(())
}

/// Says once what training and the edits that a run was given did to each creature.
pub(super) fn say_what_changed(members: &mut [Member], notes: &Notes) {
    let colours = notes.colours();
    for place in 0..members.len() {
        let member = &members[place];
        let (Some(score), Some(error)) = (member.score(), member.tag("error")) else {
            continue;
        };
        if member.tag("notified") == Some("Yes") {
            continue;
        }
        let (score, error) = (number(score), error.to_owned());
        let from_to = |was: &str| {
            let [score, was, error] =
                [&score, was, &error].map(|text| colours.paint(Style::Yellow, text));
            format!("Score: {score}, Error: {was} -> {error}")
        };
        let mut told = None;
        if let Some(training) = member.tag("trainID").filter(|id| !id.is_empty()) {
            let was = member.tag("untrained-error").unwrap_or("99999");
            let name = capital(member.tag("approach").unwrap_or("unknown"));
            let training = colours.paint(Style::Blue, training);
            let mut text = format!(
                "{name} {training} {}, {}",
                from_to(was),
                gained(was, &error, colours)
            );
            if let Some(variant) = member.tag("trainVariant").filter(|own| !own.is_empty()) {
                text.push_str(", Variant: ");
                text.push_str(variant);
            }
            told = Some(text);
        }
        let source = member.tag("CRISPR-SOURCE").filter(|own| !own.is_empty());
        let source = source.map(str::to_owned);
        if let Some(text) = &told {
            notes.info(text);
        }
        if let Some(source) = &source
            && let Some(source) = members.iter().find(|other| other.uuid() == *source)
            && let Some(was) = source.tag("error")
        {
            let dna = members[place].tag("CRISPR-DNA").unwrap_or("unknown");
            let dna = colours.paint(Style::Blue, dna);
            let came = came(was, &error, colours);
            notes.info(format!("CRISPR {dna} {}{came}", from_to(was)));
        }

        let member = &mut members[place];
        if told.is_some() || source.is_some() {
            member.set_tag("notified", "Yes");
        }
        if let Some(text) = told {
            member.set_tag("trainMsg", &text);
        }
    }
}

fn less(was: &str, error: &str) -> f64 {
    let read = |text| parse_float(text).unwrap_or(f64::NAN);
    read(was) - read(error)
}

fn gained(was: &str, error: &str, colours: Colours) -> String {
    let gain = less(was, error);
    let text = to_precision(gain, 3);
    if gain > 0.0 {
        let text = colours.paint(Style::Green, text);
        format!("👌 {}", colours.paint(Style::Bold, text))
    } else if gain < 0.0 {
        format!("👿 {}", colours.paint(Style::Red, text))
    } else {
        colours.paint(Style::White, " 🫥")
    }
}

fn came(was: &str, error: &str, colours: Colours) -> String {
    let gain = less(was, error);
    let text = number(gain);
    if gain > 0.0 {
        let text = colours.paint(Style::Green, text);
        format!(" improved {}", colours.paint(Style::Bold, text))
    } else if gain < 0.0 {
        format!(" regression {}", colours.paint(Style::Red, text))
    } else {
        colours.paint(Style::White, " neutral")
    }
}

fn capital(name: &str) -> String {
    let mut letters = name.chars();
    let first = letters.next().map(char::to_uppercase);
    first.into_iter().flatten().chain(letters).collect()
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::super::events::Note;
    use super::super::member::tests::small;
    use super::*;

    fn member(error: f64, score: f64, tags: &[(&str, &str)]) -> Member {
        let mut member = Member::new(small(score));
        member.set_score(error, score);
        for (name, value) in tags {
            member.set_tag(name, value);
        }
        member
    }

    fn said(notes: &Notes) -> Vec<String> {
        let text = |note| match note {
            Note::Line(line) => line.text,
            Note::Event(event) => panic!("{event:?}"),
        };
        notes.read(Duration::ZERO).into_iter().map(text).collect()
    }

    #[test]
    fn each_way_to_a_better_score_has_its_line() {
        let ways: [(&[(&str, &str)], &str); 8] = [
            (
                &[("approach", "fine"), ("adjusted", "1 bias")],
                "Fine tuning increased fitness by 0.5 to 0.75 adjusted 1 bias Restored: yes",
            ),
            (
                &[("approach", "backtrack"), ("adjusted", "2 weights")],
                "Backtracking increased fitness by 0.5 to 0.75 adjusted 2 weights",
            ),
            (
                &[("approach", "simplified")],
                "Simplifying improved by 0.5 to 0.75",
            ),
            (
                &[("approach", "retry"), ("adjusted", "1 bias")],
                "Retrying increased fitness by 0.5 to 0.75 adjusted 1 bias",
            ),
            (
                &[("approach", "trained"), ("trainID", "t1")],
                "Training t1 increased fitness by 0.5 to 0.75",
            ),
            (
                &[("approach", "discovered"), ("discoveryID", "d1")],
                "Discovery d1 unknown increased fitness by 0.5 to 0.75",
            ),
            (
                &[("approach", "compact"), ("old-neurons", "3")],
                "Compacting increased fitness by 0.5 to 0.75 neurons: 0 was: 3 synapses: 1 was: unknown",
            ),
            (
                &[("approach", "magic")],
                "Unknown approach 'magic' increased fitness by 0.5 to 0.75",
            ),
        ];
        let before = |name: &str| match name {
            "score" => Some("0.25".to_owned()),
            "restored" => Some("yes".to_owned()),
            _ => None,
        };
        let notes = Notes::new(false, Colours(false));
        for (tags, line) in ways {
            let mut fittest = member(0.25, 0.75, tags);
            say(&mut fittest, &before, &notes).unwrap();
            say(&mut fittest, &before, &notes).unwrap();
            assert_eq!(said(&notes), [line]);
        }
        say(&mut member(0.25, 0.75, &[]), &before, &notes).unwrap();
        assert!(said(&notes).is_empty());
        assert!(say(&mut member(0.25, 0.75, &[]), &|_| None, &notes).is_err());
    }

    #[test]
    fn what_training_and_edits_did_is_said_once() {
        let source = member(0.5, -0.5, &[]);
        let trained = [
            ("trainID", "t1"),
            ("approach", "trained"),
            ("untrained-error", "0.5"),
            ("trainVariant", "overshot"),
        ];
        let edited = [("CRISPR-SOURCE", source.uuid()), ("CRISPR-DNA", "d1")];
        let mut members = [
            member(0.25, -0.25, &trained),
            member(0.75, -0.75, &trained[..3]),
            member(1.0, -1.0, &edited),
            source,
        ];
        let notes = Notes::new(true, Colours(false));
        say_what_changed(&mut members, &notes);
        let first = "Trained t1 Score: -0.25, Error: 0.5 -> 0.25, 👌 0.250, Variant: overshot";
        assert_eq!(
            said(&notes),
            [
                first,
                "Trained t1 Score: -0.75, Error: 0.5 -> 0.75, 👿 -0.250",
                "CRISPR d1 Score: -1, Error: 0.5 -> 1 regression -0.5",
            ]
        );
        assert_eq!(members[0].tag("trainMsg"), Some(first));
        say_what_changed(&mut members, &notes);
        assert!(said(&notes).is_empty());
    }
}
