//! What agents did in the invented accounts, as the runtime writes it down.

use serde_json::{Value, json};

use crate::{Chat, World, message, now, pn};

/// What one visit to a conversation does: messages, and then the rest by its kind and value.
type Visit = (&'static [&'static str], &'static [(&'static str, bool)]);
const VISITS: [Visit; 7] = [
    (
        &[
            "Boa tarde!",
            "Achei o seu pedido aqui.",
            "Ele chega amanhã até as 18h.",
        ],
        &[],
    ),
    (
        &[
            "Bom dia! Temos sim, de três tamanhos.",
            "Quer que eu *separe* uma?",
        ],
        &[("mark-read", true)],
    ),
    (
        &["Às 18h. Na sexta, às 20h."],
        &[("mark-read", true), ("archive", true)],
    ),
    (
        &[
            "Oi! Tudo bem?",
            "Deixa eu olhar aqui no estoque.",
            "Chegaram sim, as douradas e as prateadas.",
            "Pode buscar quando quiser.",
            "Estamos aqui até as 18h. 🎈",
        ],
        &[("archive", true)],
    ),
    (&[], &[("react", true), ("mark-read", true)]),
    (
        &[
            "#Tabela de balões.pdf",
            "Segue a tabela com os preços deste mês. O frete para o segundo andar do farol é por nossa conta, e a entrega sai na quinta-feira de manhã.",
        ],
        &[("mark-read", true)],
    ),
    (&["Reservei duas cordas azuis para sábado."], &[]),
];
const DAY: u64 = 24 * 60 * 60;

impl World {
    /// Agents sent some of the account's messages, more than one journal page of them, and
    /// the terminal interface, retired since, sent others, which are the owner's.
    pub(crate) fn log_agents(&mut self) {
        let mut sends = Vec::new();
        for chat in &self.chats {
            let own = chat
                .messages
                .iter()
                .rev()
                .filter(|row| row["fromMe"] == true);
            for (index, row) in own.enumerate() {
                let sender = match index % 5 {
                    1 | 2 => "agente-ficticio",
                    4 => "whatscli-tui",
                    _ => continue,
                };
                let id = row["id"].as_str().unwrap_or_default().to_owned();
                let at = row["timestamp"].as_u64().unwrap_or(0);
                sends.push((at, format!("{sender}-{id}"), chat.jid.clone(), id));
            }
        }
        sends.sort();
        for (at, key, jid, id) in sends {
            let data = json!({ "key": key, "kind": "send", "jid": jid, "messageId": id });
            self.log_at(at, "operation-attempt", data);
        }
    }

    fn log_at(&mut self, at: u64, kind: &str, data: Value) {
        self.log(kind, data);
        if let Some(entry) = self.journal.last_mut() {
            entry["at"] = json!(at * 1000);
        }
    }

    /// Days of agents at work, in place of what was in the journal: `visits` conversations, back
    /// from now. In the newest one, nobody confirmed the last message; in the next one, the person
    /// wrote again.
    pub fn employ(&mut self, visits: usize) {
        self.journal.truncate(1);
        if visits == 0 {
            return;
        }
        let mut starts = Vec::new();
        let mut at = now() - 4 * 60 * u64::from(self.base / 50 - 1);
        while starts.len() < visits {
            // Three hours behind, the shop is open from 8 to 20.
            let hour = (at + DAY - 3 * 60 * 60) % DAY / 3600;
            if (8..20).contains(&hour) {
                starts.push(at);
            }
            // Some hours have more to do.
            at -= 60 * (9 + (hour * 7) % 17);
        }
        // Most people, and the groups. Not the first one, who has two addresses, nor the longest.
        let mut places: Vec<usize> = (1..24).filter(|place| *place != 2).collect();
        // Not the same people at the same time in both accounts.
        places.rotate_left(self.base as usize / 10 - 10);
        let answered = starts.get(1).copied();
        for (index, start) in starts.into_iter().enumerate().rev() {
            let place = places[index % places.len()];
            self.visit(place, start, index);
        }
        // While the shop is closed, the account's own messages of before are newer than the visit,
        // and the person would be answering one of those.
        if let Some(start) = answered {
            self.chats[places[1]].messages.retain(|row| {
                row["timestamp"].as_u64() < Some(start)
                    || row["id"]
                        .as_str()
                        .is_some_and(|id| id.contains("-visita-1-"))
            });
        }
        let jid = self.chats[places[1]].jid.clone();
        self.write_to(&jid, "Quero a maior, por favor!");
    }

    /// The person writes a little after the last message of the chat.
    fn write_to(&mut self, jid: &str, text: &str) {
        let Some(chat) = self.chats.iter_mut().find(|chat| chat.jid == jid) else {
            return;
        };
        let at = now() - 60;
        let content = json!({ "text": text });
        let id = format!("depois-{at}");
        chat.messages
            .insert(0, message(jid, &id, false, None, at, content));
        chat.unread = Some(true);
    }

    fn visit(&mut self, place: usize, start: u64, index: usize) {
        let (texts, rest) = VISITS[index % VISITS.len()];
        let jid = self.chats[place].jid.clone();
        let author = jid.ends_with("@g.us").then(|| pn(self.base + 3));
        let asked = json!({ "text": "Oi! Pode me ajudar com uma dúvida?" });
        let id = format!("visita-{index}");
        put(
            &mut self.chats[place],
            message(&jid, &id, false, author, start - 60, asked),
        );
        self.chats[place].unread = Some(false);
        let mut at = start;
        for (part, text) in texts.iter().enumerate() {
            let sure = index > 0 || part + 1 < texts.len();
            let read = index % 3 == 1;
            let (operation, content) = match text.strip_prefix('#') {
                Some(name) => (
                    json!({ "kind": "send-media", "jid": jid, "media": "document", "mime": "application/pdf", "caption": "", "fileName": name, "bytes": 1000, "sha256": "0" }),
                    crate::media::paper(name),
                ),
                None => (
                    json!({ "kind": "send", "jid": jid, "text": text }),
                    json!({ "text": text }),
                ),
            };
            let mut row = message(&jid, &format!("{id}-{part}"), true, None, at, content);
            row["status"] = json!(if read { 4 } else { 3 });
            let (key, message_id) = (format!("agente-{index}-{part}"), row["id"].clone());
            if sure {
                put(&mut self.chats[place], row);
            }
            let data = json!({ "key": key, "kind": operation["kind"], "jid": jid, "messageId": message_id });
            self.log_at(at, "operation-attempt", data);
            if sure {
                let named = json!({ "remoteJid": jid, "id": message_id, "fromMe": true });
                self.log_at(at, "server-ack", json!({ "key": named }));
            } else {
                self.log_at(at, "operation-uncertain", json!({ "key": key }));
            }
            self.requests.push(json!({
                "key": key,
                "operation": operation,
                "messageId": message_id,
                "attempt": if sure { "sdk-returned" } else { "uncertain" },
                "acceptance": if sure { "server-ack" } else { "unknown" },
                "delivery": if sure { "delivered" } else { "unknown" },
                "read": if sure && read { "read" } else { "unknown" },
                "errorObserved": !sure,
            }));
            at += 25;
        }
        for (kind, value) in rest {
            let key = format!("agente-{index}-{kind}");
            let mut operation = json!({ "kind": kind, "jid": jid });
            if *kind == "react" {
                operation["emoji"] = json!("✅");
            } else {
                operation["value"] = json!(value);
            }
            let data = json!({ "key": key, "kind": kind, "jid": jid, "messageId": null });
            self.log_at(at, "operation-attempt", data);
            self.requests.push(json!({
                "key": key,
                "operation": operation,
                "messageId": null,
                "attempt": "sdk-returned",
                "acceptance": if *kind == "react" { "server-ack" } else { "unknown" },
                "delivery": "unknown",
                "read": "unknown",
                "errorObserved": false,
                "appStateResponse": { "status": "version-matched" },
            }));
            at += 5;
        }
    }
}

/// In its place among the messages of the chat, by its time.
fn put(chat: &mut Chat, row: Value) {
    let at = row["timestamp"].as_u64();
    let place = chat
        .messages
        .partition_point(|other| other["timestamp"].as_u64() > at);
    chat.messages.insert(place, row);
}
