//! Profile pictures: drawn faces of nobody, and a tent for groups.

use serde_json::{Value, json};

/// Base64 of a small JPEG of each.
const FACES: [&str; 4] = [
    include_str!("../media/face-0.txt"),
    include_str!("../media/face-1.txt"),
    include_str!("../media/face-2.txt"),
    include_str!("../media/face-3.txt"),
];
const TENT: &str = include_str!("../media/tent.txt");

/// Always the same for a JID, and one in four has none.
pub fn of(jids: &Value) -> Value {
    let rows: Vec<Value> = jids
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|jid| {
            let sum: usize = jid.bytes().map(usize::from).sum();
            if sum.is_multiple_of(4) {
                return json!({ "jid": jid, "state": "none", "at": 1_700_000_000_000_u64 });
            }
            let picture = if jid.ends_with("@g.us") {
                TENT
            } else {
                FACES[sum / 4 % FACES.len()]
            };
            json!({
                "jid": jid, "state": "kept", "at": 1_700_000_000_000_u64,
                "mimetype": "image/jpeg", "data": picture.trim(),
            })
        })
        .collect();
    json!({ "pictures": rows, "paused": null })
}
