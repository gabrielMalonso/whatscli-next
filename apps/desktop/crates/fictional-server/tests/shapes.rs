//! Every answer of the fictional server has the fields and types of the CLI's own, taken
//! from its fixtures at the commit in `cli-shapes.json` by `scripts/cli-shapes.mjs`.

use fictional_server::World;
use serde_json::{Value, json};

fn kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn check(shape: &Value, value: &Value, path: &str) {
    let types = shape["types"].as_array().unwrap();
    assert!(
        types.iter().any(|known| known == kind(value)),
        "{path}: {value}"
    );
    if let Some(object) = value.as_object() {
        let none = serde_json::Map::new();
        let fields = shape["fields"].as_object().unwrap_or(&none);
        for (name, field) in fields {
            match object.get(name) {
                Some(value) => check(field, value, &format!("{path}.{name}")),
                None => assert_eq!(field["optional"], true, "{path}.{name} is missing"),
            }
        }
        // An object without known fields has a free form, such as the data of an event.
        if !fields.is_empty() {
            for name in object.keys() {
                assert!(fields.contains_key(name), "{path}.{name} is not in the CLI");
            }
        }
    }
    for (index, item) in value.as_array().into_iter().flatten().enumerate() {
        check(&shape["items"], item, &format!("{path}[{index}]"));
    }
}

#[test]
fn answers_have_the_shapes_of_the_cli() {
    let shapes: Value = serde_json::from_str(include_str!("cli-shapes.json")).unwrap();
    assert_eq!(shapes["commit"].as_str().unwrap().len(), 40);
    for mut world in World::pair() {
        world.receive(None);
        assert!(world.call("Clube incoming voice offered"));
        assert!(world.call("Clube incoming voice not-answered"));
        assert!(world.call("Clube outgoing video offered"));
        let ask = |mut request: Value| {
            request["id"] = json!("x");
            let name = request["command"].as_str().unwrap().to_owned();
            let answer = world.answer(&request.to_string());
            assert_eq!(answer["ok"], true, "{name}");
            check(&shapes["commands"][&name], &answer, &name);
            answer["data"].clone()
        };
        ask(json!({ "command": "status" }));
        for tail in [Value::Null, json!(1)] {
            ask(json!({ "command": "events", "after": 0, "tail": tail }));
        }
        ask(json!({ "command": "request", "key": "nenhuma" }));
        let chats = ask(json!({
            "command": "chats", "limit": 100, "offset": 0, "include": ["contact", "last-message"],
        }));
        let chats = chats.as_array().unwrap();
        assert!((28..=32).contains(&chats.len()), "{}", chats.len());
        for chat in chats {
            ask(json!({ "command": "chat", "jid": chat["jid"] }));
            if chat["jid"].as_str().unwrap().ends_with("@g.us") {
                let group = ask(json!({ "command": "group", "jid": chat["jid"], "members": true }));
                let members = group["members"].as_array().unwrap();
                assert_eq!(group["participantCount"], members.len());
                let group = ask(json!({ "command": "group", "jid": chat["jid"] }));
                assert!(group["members"].is_null());
            }
            if !chat["contact"].is_null() {
                ask(json!({ "command": "contact", "jid": chat["jid"] }));
            }
            let rows = ask(json!({ "command": "messages", "jid": chat["jid"], "limit": 100 }));
            assert!(!rows.as_array().unwrap().is_empty());
            ask(json!({
                "command": "messages", "jid": chat["jid"], "limit": 100, "include": ["media-preview"],
            }));
            ask(json!({
                "command": "messages", "jid": chat["jid"], "limit": 100, "include": ["receipt-people"],
            }));
        }
        let club = chats.iter().find(|chat| chat["name"] == "Clube do Balão");
        let calls = ask(json!({ "command": "calls", "jid": club.unwrap()["jid"], "limit": 100 }));
        assert_eq!(calls[0]["outcome"], Value::Null);
        assert_eq!(calls[1]["outcome"], "not-answered");
        let found = ask(json!({ "command": "search", "query": "OBRIGADO", "limit": 100 }));
        assert!(!found.as_array().unwrap().is_empty());
        let attempts = ask(json!({ "command": "events", "after": 0, "kind": "operation-attempt" }));
        let request = ask(json!({ "command": "request", "key": attempts[0]["data"]["key"] }));
        assert_eq!(request["key"], attempts[0]["data"]["key"]);
    }
}

#[test]
fn filters_and_refusals_work_as_in_the_cli() {
    let [world, _] = World::pair();
    let ask = |request: Value| world.answer(&request.to_string());
    let count = |unread: Value, archived: Value| {
        let request = json!({
            "command": "chats", "limit": 100, "unread": unread, "archived": archived,
        });
        ask(request)["data"].as_array().unwrap().len()
    };
    let all = count(Value::Null, Value::Null);
    assert_eq!(
        count(Value::Null, json!(true)) + count(Value::Null, json!("not-true")),
        all
    );
    assert!(count(json!(true), json!("not-true")) > 2);
    assert_eq!(count(json!("unknown"), Value::Null), 1);
    assert_eq!(
        ask(json!({ "command": "send" }))["code"],
        "INVALID_ARGUMENT"
    );
    // Both chats of a proven person, under either address.
    let found = |jid: &str| {
        ask(json!({ "command": "search", "query": "a", "jid": jid, "limit": 100 }))["data"].clone()
    };
    let both = found("12025550101@s.whatsapp.net");
    assert_eq!(both, found("9000100002@lid"));
    let homes = both.as_array().unwrap().iter().map(|row| &row["jid"]);
    assert_eq!(homes.collect::<std::collections::HashSet<_>>().len(), 2);
    // Without the chat that holds only a notice, and without status posts.
    let talked = json!({ "command": "chats", "limit": 100, "withMessages": true });
    assert_eq!(ask(talked)["data"].as_array().unwrap().len(), all - 2);
    let other = json!({ "command": "status", "expectAccount": "12025550199" });
    assert_eq!(ask(other)["code"], "ACCOUNT_MISMATCH");
}
