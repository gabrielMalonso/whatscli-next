//! Profile pictures: drawn faces of nobody, and a tent for groups.

use serde_json::{Value, json};

use crate::World;

/// Base64 of a small JPEG of each.
const FACES: [&str; 4] = [
    include_str!("../media/face-0.txt"),
    include_str!("../media/face-1.txt"),
    include_str!("../media/face-2.txt"),
    include_str!("../media/face-3.txt"),
];
const TENT: &str = include_str!("../media/tent.txt");

const AT: u64 = 1_700_000_000_000;

fn row(jid: &str, picture: Option<&str>) -> Value {
    match picture {
        Some(picture) => json!({
            "jid": jid, "state": "kept", "at": AT,
            "mimetype": "image/jpeg", "data": picture.trim(),
        }),
        None => json!({ "jid": jid, "state": "none", "at": AT }),
    }
}

impl World {
    /// The person chose another picture for the account, by its number, or took it off.
    pub fn set_face(&mut self, face: &str) -> bool {
        self.face = face.parse().ok().filter(|face| *face < FACES.len());
        self.face.is_some() || face.is_empty()
    }

    /// The account's own. Always the same for another person, and one in four has none.
    pub(crate) fn pictures(&self, jids: &Value) -> Value {
        let own = format!("{}@s.whatsapp.net", self.number);
        let rows: Vec<Value> = jids
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(|jid| {
                if jid == own {
                    return row(jid, self.face.map(|face| FACES[face]));
                }
                // The same under both JIDs of a person.
                let person = self.peer(jid).map_or(jid, |peer| jid.min(&peer.jid));
                let sum: usize = person.bytes().map(usize::from).sum();
                let picture = if jid.ends_with("@g.us") {
                    TENT
                } else {
                    FACES[(sum + sum / 4) % FACES.len()]
                };
                row(jid, (!sum.is_multiple_of(4)).then_some(picture))
            })
            .collect();
        json!({ "pictures": rows, "paused": null })
    }
}
