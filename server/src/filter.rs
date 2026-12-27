//! Filters in MPD's language, for lists that MPD doesn't know: albums, radio stations and the jukebox.

use crate::{mpd::Pairs, song};

/// Quotes a text for MPD's filter language.
pub fn quote(text: &str) -> String {
    let mut quoted = String::from("'");
    for c in text.chars() {
        if matches!(c, '\'' | '"' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    quoted.push('\'');
    quoted
}

/// Whether a text could be a filter. MPD checks the rest.
pub fn looks_right(text: &str) -> bool {
    text.is_empty() || (text.starts_with('(') && text.ends_with(')'))
}

#[derive(Debug, PartialEq)]
pub struct Condition {
    pub tag: String,
    exact: bool,
    text: String,
}

/// Conditions that must all be met, such as "((Artist == 'Alice') AND (Album contains 'x'))".
#[derive(Debug, Default, PartialEq)]
pub struct Filter(pub Vec<Condition>);

impl Filter {
    /// None for filters with other operators, which only MPD understands.
    pub fn read(expression: &str) -> Option<Self> {
        if expression.is_empty() {
            return Some(Filter::default());
        }
        let mut rest = expression.strip_prefix('(')?.strip_suffix(')')?;
        let mut conditions = Vec::new();
        loop {
            let (condition, after) = Condition::read(rest)?;
            conditions.push(condition);
            if after.is_empty() {
                return Some(Filter(conditions));
            }
            rest = after.strip_prefix(" AND ")?;
        }
    }

    /// Regardless of upper and lower case, like MPD's own search.
    pub fn matches(&self, tags: &Pairs) -> bool {
        self.0.iter().all(|condition| condition.matches(tags))
    }
}

impl Condition {
    /// Reads one condition, and returns what comes after it.
    fn read(text: &str) -> Option<(Self, &str)> {
        let (tag, rest) = text.strip_prefix('(')?.split_once(' ')?;
        let (operator, quoted) = rest.split_once(' ')?;
        let exact = match operator {
            "==" => true,
            "contains" => false,
            _ => return None,
        };
        let mut chars = quoted.chars();
        let end = chars.next().filter(|c| matches!(c, '\'' | '"'))?;
        let mut value = String::new();
        loop {
            match chars.next()? {
                '\\' => value.push(chars.next()?),
                c if c == end => break,
                c => value.push(c),
            }
        }
        let after = chars.as_str().strip_prefix(')')?;
        let condition = Condition {
            tag: tag.to_string(),
            exact,
            text: value.to_lowercase(),
        };
        Some((condition, after))
    }

    fn matches(&self, tags: &Pairs) -> bool {
        let fits = |value: &str| {
            let value = value.to_lowercase();
            match self.exact {
                true => value == self.text,
                false => value.contains(&self.text),
            }
        };
        match self.tag.as_str() {
            "any" => tags.iter().any(|(_, value)| fits(value)),
            tag => song::values(tags, tag).into_iter().any(fits),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tags(pairs: &[(&str, &str)]) -> Pairs {
        pairs
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn reads_what_quote_writes() {
        for text in ["AC/DC", "it's \"so\"", "back\\slash", "a) AND (b"] {
            let filter = Filter::read(&format!("((Artist == {}))", quote(text))).unwrap();
            assert!(filter.matches(&tags(&[("Artist", text)])), "{text}");
        }
    }

    #[test]
    fn needs_all_conditions() {
        let filter =
            Filter::read("((Genres contains 'JAZZ') AND (Country == \"Germany\"))").unwrap();
        assert!(filter.matches(&tags(&[
            ("Genres", "Pop"),
            ("Genres", "Cool Jazz"),
            ("Country", "germany")
        ])));
        assert!(!filter.matches(&tags(&[("Genres", "Jazz"), ("Country", "Austria")])));
    }

    #[test]
    fn leaves_other_filters_to_mpd() {
        for text in [
            "((Artist =~ 'x'))",
            "((Artist == 'x')",
            "Artist",
            "((!(Artist == 'x')))",
            "((Artist == 'x') OR (a == 'b'))",
        ] {
            assert_eq!(Filter::read(text), None, "{text}");
        }
        assert!(Filter::read("").unwrap().matches(&tags(&[])));
    }
}
