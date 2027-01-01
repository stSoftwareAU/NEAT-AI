//! The calls that make the first creature of a run.
//!
//! Each has the creature apart, on a line of its own. The random numbers follow from
//! `seed`; without one, nobody can know them.

use neat_core::cost::output_squash_for_cost;
use neat_core::training_data::{TrainingDataConfig, TrainingDataError, read_dir};
use neat_core::{Creature, Layer, Layers, MutationError, ProblemHints};

use super::construction::file;
use super::{Answer, Request};
use crate::Error;
use crate::random::Numbers;

/// Connects `inputs` to `outputs`, through the hidden `layers` if there are any. A
/// layer has its `count` and maybe its `squash`. The outputs have `outputSquash`, or
/// else the one that suits the cost `costName`.
pub(super) fn random(request: &Request) -> Answer {
    let (inputs, outputs) = size(request)?;
    let hidden = match request.optional("layers") {
        Some(_) => request.list("layers", |layer| {
            Ok(Layer {
                neurons: layer.count("count")?,
                squash: squash(layer, "squash")?,
            })
        })?,
        None => Vec::new(),
    };
    let suits = |cost| output_squash_for_cost(cost, outputs as f64).map(str::to_owned);
    let layers = Layers {
        hidden,
        output_squash: match squash(request, "outputSquash")? {
            Some(squash) => Some(squash),
            None => request.optional_text("costName")?.and_then(suits),
        },
    };
    made(request, |random| {
        Creature::with_layers(inputs, outputs, &layers, random)
    })
}

/// Makes one that suits the problem that the request describes.
pub(super) fn for_problem(request: &Request) -> Answer {
    let (inputs, outputs) = size(request)?;
    let hints = hints(request)?;
    made(request, |random| {
        Creature::for_problem(inputs, outputs, &hints, random)
    })
}

/// Like [`for_problem`], for the records in the folder `data`.
pub(super) fn for_dataset(request: &Request) -> Answer {
    let (inputs, outputs) = size(request)?;
    let hints = hints(request)?;
    let data = request.path("data")?;
    let records =
        read_dir(data, &TrainingDataConfig::new(inputs, outputs)).map_err(|cause| match cause {
            TrainingDataError::InvalidConfig { message } => Error::invalid(message),
            cause => Error::file(data, "read the training data in", cause),
        })?;
    made(request, |random| {
        Creature::for_dataset(&records, &hints, random)
    })
}

fn made(
    request: &Request,
    make: impl FnOnce(&mut dyn FnMut() -> f64) -> Result<Creature, MutationError>,
) -> Answer {
    let numbers = Numbers::new(request.seed());
    let creature =
        make(&mut || numbers.next()).map_err(|refused| Error::invalid(refused.to_string()))?;
    Ok(vec![("creature", file(&creature)?)])
}

fn size(request: &Request) -> Result<(usize, usize), Error> {
    Ok((request.count("inputs")?, request.count("outputs")?))
}

/// The squash that was asked for. `*` asks for any.
fn squash(request: &Request, name: &str) -> Result<Option<String>, Error> {
    let squash = request.optional_text(name)?;
    Ok(squash.filter(|&squash| squash != "*").map(str::to_owned))
}

fn hints(request: &Request) -> Result<ProblemHints, Error> {
    let optional_count = |name| request.optional(name).map(|_| request.count(name));
    let range = request.optional("outputRange");
    let range = range.map(|_| {
        let range = request.nested("outputRange")?;
        Ok((range.signed("min")?, range.signed("max")?))
    });
    Ok(ProblemHints {
        cost: request.optional_text("cost")?.map(str::to_owned),
        output_range: range.transpose()?,
        hidden_neurons: optional_count("hiddenCapacity").transpose()?,
        hidden_squash: request.optional_text("hiddenSquash")?.map(str::to_owned),
        feedback: request.optional_flag("feedbackEnabled")?,
        warm_up_generations: optional_count("warmupGenerations")
            .transpose()?
            .map_or(0, |count| u32::try_from(count).unwrap_or(u32::MAX)),
    })
}

#[cfg(test)]
mod tests {
    use neat_core::training_data::write_dir;
    use neat_core::{TrainingDataConfig, TrainingRecord};

    use super::super::answer;
    use super::*;

    /// The creature on the second line of the answer to a call.
    fn ask(call: &str, fields: &str) -> Result<Creature, Error> {
        let answer = answer(&format!(r#"{{"call": "creature.{call}", {fields}}}"#))?;
        let (first, creature) = answer.split_once('\n').expect("two lines");
        assert_eq!(first, "{}");
        Ok(Creature::from_json(creature).expect("a creature"))
    }

    fn squashes(creature: &Creature) -> Vec<&str> {
        let neurons = creature.structure().neurons.iter();
        neurons
            .map(|neuron| neuron.squash.as_deref().unwrap_or("none"))
            .collect()
    }

    #[test]
    fn the_same_seed_gives_the_same_creature() {
        let of = |seed: u32| {
            let creature = ask(
                "new",
                &format!(r#""inputs": 3, "outputs": 2, "seed": {seed}"#),
            );
            creature.unwrap().to_json().unwrap()
        };
        assert_eq!(of(7), of(7));
        assert_ne!(of(7), of(8));
    }

    #[test]
    fn the_layers_and_the_outputs_have_what_was_asked_for() {
        let size = r#""inputs": 3, "outputs": 1"#;
        let layers = r#""layers": [{"count": 2, "squash": "TANH"}, {"count": 1, "squash": "*"}]"#;
        let creature = ask("new", &format!(r#"{size}, {layers}, "costName": "HINGE""#)).unwrap();
        assert_eq!(creature.structure().synapses.len(), 3 * 2 + 2 + 1);
        let found = squashes(&creature);
        assert_eq!((found[0], found[1], found[3]), ("TANH", "TANH", "TANH"));

        // What is asked for goes before what suits the cost.
        let asked = format!(r#"{size}, "outputSquash": "LOGISTIC", "costName": "HINGE""#);
        assert_eq!(squashes(&ask("new", &asked).unwrap()), ["LOGISTIC"]);
    }

    #[test]
    fn a_problem_decides_the_layer_and_the_squashes() {
        let problem = r#""inputs": 3, "outputs": 1, "outputRange": {"min": 0, "max": 1}"#;
        let more = r#""hiddenCapacity": 2, "hiddenSquash": "ELU", "feedbackEnabled": true"#;
        let warm = r#""warmupGenerations": 5"#;
        let creature = ask("forProblem", &format!("{problem}, {more}, {warm}")).unwrap();
        assert_eq!(squashes(&creature), ["ELU", "ELU", "LOGISTIC"]);
        assert!(!creature.structure().forward_only);
        assert_eq!(creature.tags().get("warmupGenerations"), Some("5"));
    }

    #[test]
    fn the_records_in_a_folder_decide_the_bias_of_an_output() {
        let folder = tempfile::tempdir().unwrap();
        let record = |input, output| TrainingRecord {
            inputs: vec![input],
            outputs: vec![output],
        };
        let records = [record(1.0, 10.0), record(2.0, 20.0)];
        write_dir(folder.path(), &TrainingDataConfig::new(1, 1), &records, 9).unwrap();
        let of = |data: &str| {
            ask(
                "forDataset",
                &format!(r#""inputs": 1, "outputs": 1, "data": {data:?}"#),
            )
        };
        let creature = of(folder.path().to_str().unwrap()).unwrap();
        let output = creature.structure().neurons.last().unwrap();
        assert_eq!(output.bias, 15.0);

        let missing = of("/no/such/folder").unwrap_err();
        assert!(matches!(missing, Error::Invalid(_)), "{missing}");
    }

    #[test]
    fn what_cannot_be_made_is_refused() {
        for fields in [
            r#""inputs": 0, "outputs": 1"#,
            r#""inputs": 2, "outputs": 1, "layers": [{"count": 0}]"#,
            r#""inputs": 2, "outputs": 1, "outputSquash": "IF""#,
            r#""inputs": 2, "outputs": 1, "outputSquash": "NOTHING""#,
        ] {
            let refused = ask("new", fields).unwrap_err();
            assert!(matches!(refused, Error::Invalid(_)), "{fields}: {refused}");
        }
    }
}
