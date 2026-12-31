//! One child, of two parents that were chosen for each other.

use neat_core::Creature;
use neat_core::crossover::BreedOptions;

use super::Random;
use crate::Error;

/// The child of `mother` and `father`, or none when they have none this time. The
/// next try may go otherwise. `new_uuid` names the neurons that neither parent has.
///
/// The child inherits what its mother remembers, or its father when she remembers
/// nothing. When neither has a record that fits it, one is started from the mother if
/// `mother_score` is given.
///
/// # Errors
///
/// When the parents can't be crossed at all.
pub fn child(
    mother: &Creature,
    father: &Creature,
    mother_score: Option<f64>,
    options: &BreedOptions,
    random: Random,
    new_uuid: &mut dyn FnMut() -> String,
) -> Result<Option<Creature>, Error> {
    let child = mother.breed(father, options, random, new_uuid);
    let child =
        child.map_err(|cause| Error::invalid(format!("the parents have no child: {cause}")));
    let Some(mut child) = child? else {
        return Ok(None);
    };
    let remembers = if mother.memetic().is_some() {
        mother
    } else {
        father
    };
    if !child.inherit_memetic(remembers)
        && let Some(score) = mother_score
    {
        child.start_memetic(mother, score);
    }
    Ok(Some(child))
}
