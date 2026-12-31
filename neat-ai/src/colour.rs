//! The colours of the lines for a terminal.

use std::fmt::Display;

/// How a text stands out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Style {
    Bold,
    Red,
    Green,
    Yellow,
    Blue,
    Cyan,
    White,
}

/// Whether lines have colours.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Colours(pub bool);

impl Colours {
    /// `text` in this `style`, when there are colours.
    pub(crate) fn paint(self, style: Style, text: impl Display) -> String {
        if !self.0 {
            return text.to_string();
        }
        let (start, end) = match style {
            Style::Bold => (1, 22),
            Style::Red => (31, 39),
            Style::Green => (32, 39),
            Style::Yellow => (33, 39),
            Style::Blue => (34, 39),
            Style::Cyan => (36, 39),
            Style::White => (37, 39),
        };
        format!("\x1b[{start}m{text}\x1b[{end}m")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_painted_only_when_there_are_colours() {
        let painted = Colours(true).paint(Style::Bold, Colours(true).paint(Style::Cyan, "a"));
        assert_eq!(painted, "\x1b[1m\x1b[36ma\x1b[39m\x1b[22m");
        assert_eq!(Colours(false).paint(Style::Red, 1.5), "1.5");
    }
}
