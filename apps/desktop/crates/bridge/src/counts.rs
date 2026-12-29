//! How many chats are unread, in each account and on the icon of the app.

/// Unread chats of one account, as far as it is known.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Count {
    /// The app has just opened.
    Waiting,
    Unknown,
    Known {
        count: usize,
        more: bool,
    },
}

/// The number on the icon, for all accounts together. What is not known is never left out
/// silently: `3+` is at least three, and `?` is nothing known. `None` while the app opens.
pub fn label(counts: impl Iterator<Item = Count>) -> Option<Option<String>> {
    let (mut sum, mut uncertain) = (0, false);
    for count in counts {
        match count {
            Count::Waiting => return None,
            Count::Unknown => uncertain = true,
            Count::Known { count, more } => {
                sum += count;
                uncertain |= more;
            }
        }
    }
    Some(match (sum, uncertain) {
        (0, false) => None,
        (0, true) => Some("?".to_owned()),
        (sum, false) => Some(sum.to_string()),
        (sum, true) => Some(format!("{sum}+")),
    })
}
