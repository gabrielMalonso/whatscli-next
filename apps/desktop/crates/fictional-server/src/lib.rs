//! Invented accounts that answer like a whatscli-next runtime. No name, number or message
//! here belongs to anyone: the numbers are reserved for fiction (+1 202 555 01xx).

use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};

const NAMES: [&str; 20] = [
    "Astronauta Pipoca",
    "Baronesa Abacate",
    "Capitão Cenoura",
    "Dona Marmota",
    "Engenheiro Girassol",
    "Fada Panqueca",
    "General Jujuba",
    "Homem Biscoito",
    "Irmãs Tangerina",
    "Jardineira Cometa",
    "Lorde Guarda-Chuva",
    "Maestro Berinjela",
    "Navegador Pudim",
    "Oráculo da Esquina",
    "Princesa Parafuso",
    "Rei dos Botões",
    "Senhora Nuvem",
    "Tia Locomotiva",
    "Visconde Azulejo",
    "Zelador da Lua",
];
const TEXTS: [&str; 10] = [
    "Oi! O pedido de estrelas de papel já chegou?",
    "Chegou sim, pode buscar quando quiser.",
    "Que horas a loja fecha hoje?",
    "Às 18h. Na sexta, às 20h.",
    "Vou levar *três* e devolver o guarda-chuva invisível.",
    "Combinado 👍",
    "Este texto tem <b>marcação</b> e <img src=x> que devem aparecer como texto.",
    "Uma mensagem mais longa, para ver a quebra de linha: o dragão de pelúcia do segundo andar pediu para avisar que a reunião dos brinquedos mudou de sala, e que cada um deve levar a própria almofada.\n\nObrigado!",
    "Pode repetir o endereço?",
    "Rua dos Exemplos, 100, ao lado do farol de chocolate.",
];

/// One invented account and everything its runtime would have stored.
pub struct World {
    /// Digits of the account's number.
    pub number: String,
    pub name: &'static str,
    base: u32,
    chats: Vec<Chat>,
    journal: Vec<Value>,
    received: usize,
}

struct Chat {
    jid: String,
    name: Option<String>,
    contact: Value,
    unread: Option<bool>,
    archived: Option<bool>,
    /// Newest first.
    messages: Vec<Value>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

fn pn(number: u32) -> String {
    format!("1202555{number:04}@s.whatsapp.net")
}

impl World {
    /// The two accounts of the demonstration.
    pub fn pair() -> [Self; 2] {
        [
            Self::new("Livraria Exemplo", 100),
            Self::new("Oficina Exemplo", 150),
        ]
    }

    /// Gives the account as many chat rows as a long-used one: mostly contacts whose chat holds
    /// only a system notice, which the list hides.
    pub fn grow(&mut self) {
        for index in 0..5_500_u64 {
            let jid = format!("8000{}{index:05}@lid", self.base);
            let person = NAMES[index as usize % NAMES.len()];
            let name = label("name", &format!("{person} {}", index + 1), &jid);
            let count = if index % 9 == 0 { 3 } else { 0 };
            let contact = contact(None, "unknown", vec![name]);
            self.add(&jid, None, contact, count, 1500 + index * 97);
            let chat = self.chats.last_mut().expect("just added");
            chat.unread = Some(index % 90 == 0);
            chat.archived = Some(index % 36 == 0);
        }
    }

    fn new(name: &'static str, base: u32) -> Self {
        let mut world = Self {
            number: format!("1202555{base:04}"),
            name,
            base,
            chats: Vec::new(),
            journal: Vec::new(),
            received: 0,
        };
        for (index, person) in NAMES.iter().enumerate() {
            let jid = pn(base + 1 + index as u32);
            let label = label("name", person, &jid);
            // The first person also has a LID chat, below.
            let mapping = if index == 0 { "known" } else { "unknown" };
            let contact = contact(Some(&jid), mapping, vec![label]);
            let count = match index {
                0 => 240,
                1 => 90,
                _ => 3 + index % 9,
            };
            world.add(&jid, None, contact, count, 1 + index as u64 * 47);
        }
        for (index, title) in [
            "Clube do Balão",
            "Entregas da Semana Fictícia",
            "Condomínio Nuvem Nove",
            "Ensaio da Banda de Papel",
        ]
        .iter()
        .enumerate()
        {
            let jid = format!("12036300000000{base}{index}@g.us");
            let count = if index == 0 { 120 } else { 12 };
            world.add(
                &jid,
                Some(title),
                Value::Null,
                count,
                20 + index as u64 * 300,
            );
        }
        // A number without a name, and one that only gave itself a name.
        let unnamed = pn(base + 21);
        let own_name = pn(base + 22);
        world.add(
            &unnamed,
            None,
            contact(Some(&unnamed), "unknown", vec![]),
            5,
            65,
        );
        let labels = vec![label("notify", "Pipa Vermelha", &own_name)];
        world.add(
            &own_name,
            None,
            contact(Some(&own_name), "unknown", labels),
            4,
            400,
        );
        // LIDs: one with nothing known, one proven to be the first person.
        let lid = format!("9000{base}001@lid");
        world.add(&lid, None, contact(None, "unknown", vec![]), 6, 33);
        let first = pn(base + 1);
        let linked = format!("9000{base}002@lid");
        let labels = vec![label("name", NAMES[0], &first)];
        world.add(
            &linked,
            None,
            contact(Some(&first), "known", labels),
            3,
            900,
        );
        // What the list hides: a chat with only a system notice, and status posts.
        let silent = format!("9000{base}003@lid");
        world.add(&silent, None, contact(None, "unknown", vec![]), 0, 5);
        world.add("status@broadcast", None, Value::Null, 2, 8);

        for (index, chat) in world.chats.iter_mut().enumerate() {
            chat.unread = match index {
                0 | 3 | 7 | 20 | 26 | 27 => Some(true),
                12 => None,
                _ => Some(false),
            };
            chat.archived = match index {
                16..=19 | 23 => Some(true),
                13 => None,
                _ => Some(false),
            };
        }
        // The two accounts must not look the same.
        if base != 100 {
            world.chats[0].unread = Some(false);
            world.chats[20].unread = Some(false);
            // Nothing archived, for the empty list.
            for chat in &mut world.chats {
                chat.archived = chat.archived.map(|_| false);
            }
        }
        world.log("connection", json!({ "connection": "open" }));
        // Sent by an agent: an old message, and one that is the last of its chat.
        for (person, index) in [(2, 1), (3, 4)] {
            let jid = pn(base + person);
            let id = message_id(&jid, index);
            let key = format!("agente-ficticio-{base}-{person}");
            world.log(
                "operation-attempt",
                json!({ "key": key, "kind": "send", "jid": jid, "messageId": id }),
            );
        }
        world
    }

    /// What was recorded for a key, with its message.
    fn request(&self, key: &str) -> Option<Value> {
        let attempt = &self.journal.iter().find(|row| row["data"]["key"] == key)?["data"];
        let chat = self.chats.iter().find(|chat| attempt["jid"] == chat.jid)?;
        let sent = |message: &&Value| message["id"] == attempt["messageId"];
        let message = chat.messages.iter().find(sent)?;
        Some(json!({
            "key": key,
            "operation": { "kind": "send", "jid": chat.jid, "text": message["text"] },
            "messageId": message["id"],
            "attempt": "sdk-returned",
            "acceptance": "server-ack",
            "delivery": "delivered",
            "read": "unknown",
            "errorObserved": false,
        }))
    }

    fn log(&mut self, kind: &str, data: Value) {
        self.journal.push(json!({
            "sequence": self.journal.len() + 1,
            "at": now() * 1000,
            "kind": kind,
            "data": data,
        }));
    }

    fn add(&mut self, jid: &str, name: Option<&str>, contact: Value, count: usize, ago: u64) {
        let latest = now() - ago * 60;
        let mut messages: Vec<Value> = Vec::new();
        for index in 0..count {
            // The newest is written last and gets the time asked for.
            let at = latest - (count - 1 - index) as u64 * 540;
            let message = self.message(jid, index, at, &messages);
            messages.insert(0, message);
        }
        if count == 0 {
            let mut notice = message(jid, "aviso", false, None, latest, json!({}));
            notice["stubType"] = json!(39);
            notice["text"] = Value::Null;
            notice["contentType"] = Value::Null;
            messages.push(notice);
        }
        self.chats.push(Chat {
            jid: jid.to_owned(),
            name: name.map(str::to_owned),
            contact,
            unread: None,
            archived: None,
            messages,
        });
    }

    /// The `index`-th message of a chat: mostly text, with one of each kind now and then.
    fn message(&self, jid: &str, index: usize, at: u64, before: &[Value]) -> Value {
        let own = index % 3 == 1;
        let author = jid
            .ends_with("@g.us")
            .then(|| pn(self.base + if own { 0 } else { 1 + index as u32 % 7 }));
        let media = |kind: &str, mimetype: &str, file: Option<&str>, bytes: u64, text: Value| {
            json!({
                "contentType": kind,
                "text": text,
                "media": { "mimetype": mimetype, "fileName": file, "bytes": bytes },
            })
        };
        let content = match index % 17 {
            4 => media(
                "imageMessage",
                "image/jpeg",
                None,
                284_000,
                json!("A vitrine nova"),
            ),
            7 => media(
                "audioMessage",
                "audio/ogg; codecs=opus",
                None,
                41_000,
                Value::Null,
            ),
            10 => media(
                "documentMessage",
                "application/pdf",
                Some("catalogo-ficticio.pdf"),
                1_240_000,
                Value::Null,
            ),
            13 => media("videoMessage", "video/mp4", None, 5_200_000, Value::Null),
            15 => media("stickerMessage", "image/webp", None, 22_000, Value::Null),
            5 | 11 => {
                let quoted = &before[1];
                json!({
                    "contentType": "extendedTextMessage",
                    "quote": {
                        "reference": {
                            "jid": jid,
                            "id": quoted["id"],
                            "participant": quoted["participant"].as_str().unwrap_or(jid),
                        },
                        "source": "embedded",
                        "state": "available",
                        "text": quoted["text"],
                        "contentType": quoted["contentType"],
                    },
                })
            }
            _ => json!({}),
        };
        let mut message = message(jid, &index.to_string(), own, author, at, content);
        if message["text"].is_null() && message["media"].is_null() {
            message["text"] = json!(TEXTS[(index + jid.len()) % TEXTS.len()]);
        }
        if own {
            message["status"] = json!(2 + index % 3);
        }
        if index % 8 == 2 {
            message["reactions"] = json!([
                { "emoji": "❤️", "fromMe": !own, "sender": null, "timestamp": at + 60 }
            ]);
        }
        message
    }

    /// A message arrives now, as a runtime stores and journals a live one. Returns its chat.
    pub fn receive(&mut self, text: Option<&str>) -> String {
        // The fourth person first: that chat is already unread; the next ones are not.
        let index = 3 + self.received % 9;
        self.received += 1;
        let id = format!("nova-{}", self.received);
        let text = text.unwrap_or("Mensagem nova, inventada agora mesmo.");
        let chat = &mut self.chats[index];
        let content = json!({ "text": text });
        let message = message(&chat.jid, &id, false, None, now(), content);
        let key = json!({ "remoteJid": chat.jid, "id": message["id"], "fromMe": false });
        chat.messages.insert(0, message);
        chat.unread = Some(true);
        let jid = chat.jid.clone();
        self.log(
            "messages.upsert",
            json!({ "type": "notify", "keys": [key] }),
        );
        jid
    }

    /// Answers one request line.
    pub fn answer(&self, line: &str) -> Value {
        let request: Value = serde_json::from_str(line).unwrap_or_default();
        let id = &request["id"];
        let refuse = |code: &str, error: &str| json!({ "id": id, "ok": false, "error": error, "code": code });
        if request["expectAccount"]
            .as_str()
            .is_some_and(|expected| expected != self.number)
        {
            return refuse(
                "ACCOUNT_MISMATCH",
                "The linked WhatsApp account is not the expected account; nothing was done",
            );
        }
        let text = |field: &str| request[field].as_str().unwrap_or_default();
        let number = |field: &str, or: u64| request[field].as_u64().unwrap_or(or) as usize;
        let chat = |jid: &str| self.chats.iter().find(|chat| chat.jid == jid);
        let page = |rows: Vec<Value>| -> Value {
            rows.into_iter()
                .skip(number("offset", 0))
                .take(number("limit", 20))
                .collect()
        };
        let mut peer = None;
        let data = match text("command") {
            "status" => self.status(),
            "chats" => {
                let mut chats: Vec<&Chat> = self
                    .chats
                    .iter()
                    .filter(|chat| {
                        matches(&request["unread"], chat.unread)
                            && matches(&request["archived"], chat.archived)
                    })
                    .collect();
                chats.sort_by_key(|chat| std::cmp::Reverse(chat.timestamp()));
                let includes = |name: &str| {
                    request["include"]
                        .as_array()
                        .is_some_and(|list| list.iter().any(|item| item == name))
                };
                // Only the rows of the page are built: an account may have thousands.
                chats
                    .into_iter()
                    .skip(number("offset", 0))
                    .take(number("limit", 20))
                    .map(|chat| {
                        let mut row = chat.view();
                        if includes("contact") {
                            row["contact"] = chat.contact.clone();
                        }
                        if includes("last-message") {
                            row["lastMessage"] = chat.last_message();
                        }
                        row
                    })
                    .collect()
            }
            "chat" => {
                peer = self.linked_peer(text("jid"));
                chat(text("jid")).map_or(Value::Null, Chat::view)
            }
            "contact" => self.contact(text("jid")),
            "messages" => {
                peer = self.linked_peer(text("jid"));
                page(chat(text("jid")).map_or(vec![], |chat| chat.messages.clone()))
            }
            "search" => {
                let query = text("query").to_lowercase();
                let mut found: Vec<Value> = self
                    .chats
                    .iter()
                    .filter(|chat| request["jid"].is_null() || chat.jid == text("jid"))
                    .flat_map(|chat| &chat.messages)
                    .filter(|message| {
                        message["text"]
                            .as_str()
                            .is_some_and(|text| text.to_lowercase().contains(&query))
                    })
                    .cloned()
                    .collect();
                found.sort_by_key(|message| std::cmp::Reverse(message["timestamp"].as_u64()));
                page(found)
            }
            "events" => {
                let after = number("after", 0) as u64;
                let rows: Vec<&Value> = self
                    .journal
                    .iter()
                    .filter(|row| row["sequence"].as_u64() > Some(after))
                    .filter(|row| request["kind"].is_null() || row["kind"] == request["kind"])
                    .collect();
                let skip = request["tail"]
                    .as_u64()
                    .map_or(0, |tail| rows.len().saturating_sub(tail as usize));
                rows.into_iter().skip(skip).take(100).cloned().collect()
            }
            "request" => self.request(text("key")).unwrap_or_default(),
            _ => return refuse("INVALID_ARGUMENT", "Unknown command"),
        };
        let mut response = json!({
            "id": id,
            "ok": true,
            "data": data,
            "running": true,
            "pid": std::process::id(),
            "connection": "open",
            "recovery": {
                "state": "open", "reason": null, "code": null, "attempt": 0,
                "nextRetryAt": null, "since": self.journal[0]["at"],
            },
            "receiveContinuity": {
                "status": "unproven",
                "lastInterruption": { "at": self.journal[0]["at"], "reason": "runtime-start" },
            },
            "source": "local",
            "coverage": "partial",
            "appState": "unknown",
            "receivedPendingNotifications": true,
            "issues": [],
            "activeIssues": [],
        });
        if let Some(peer) = peer {
            response["linkedPeer"] = peer;
        }
        response
    }

    fn status(&self) -> Value {
        json!({
            "build": { "fingerprint": format!("sha256:{}", "0".repeat(64)) },
            "observability": {
                "configured": false, "enabled": false, "effective": false, "degraded": false,
                "dropped": 0, "session": "0".repeat(32), "generation": 0,
                "limits": {
                    "days": 5, "bytes": 8_388_608, "files": 32, "segments": 31,
                    "segment": 262_144, "line": 4096, "sampleMs": 60_000,
                },
                "directory": "/tmp/ficticio",
                "scope": "process-counters",
                "captureCompleteness": "unknown",
                "samplerActive": false,
                "preferenceWatchDegraded": false,
            },
            "hasLinkedCredentials": true,
            "registered": true,
            "accountJid": format!("{}:1@s.whatsapp.net", self.number),
            "accountLid": format!("9000{}000:1@lid", self.base),
            "allowedJid": null,
            "networkEnabled": true,
            "qrAvailable": false,
            "protocol": {
                "unhandledStanzas": {}, "demandedAcks": {},
                "offlinePending": null, "offlineSyncStalled": false,
            },
            "waVersion": null,
            "issueHistory": [],
        })
    }

    /// The person's other chat, only under a known mapping.
    fn peer(&self, jid: &str) -> Option<&Chat> {
        let known = |chat: &&Chat| chat.contact["mapping"] == "known";
        self.chats
            .iter()
            .filter(known)
            .find(|chat| chat.jid == jid)?;
        self.chats.iter().filter(known).find(|chat| chat.jid != jid)
    }

    fn linked_peer(&self, jid: &str) -> Option<Value> {
        if !is_person(jid) {
            return None;
        }
        let Some(peer) = self.peer(jid) else {
            return Some(json!({ "mapping": "unknown", "jid": null }));
        };
        let view = peer.view();
        Some(json!({
            "mapping": "known",
            "jid": peer.jid,
            "observedChat": true,
            "hasMessages": true,
            "activity": view["activity"],
            "unread": view["unread"],
            "archived": view["archived"],
            "latestIncoming": view["latestIncoming"],
        }))
    }

    fn contact(&self, jid: &str) -> Value {
        let summary = self
            .chats
            .iter()
            .find(|chat| chat.jid == jid)
            .map_or(Value::Null, |chat| chat.contact.clone());
        let contacts: Vec<Value> = summary["labels"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|label| {
                let field = label["field"].as_str().unwrap_or_default();
                json!({
                    "jid": label["jid"],
                    "source": label["source"],
                    "observedAt": label["observedAt"],
                    "metadata": { field: {
                        "value": label["value"],
                        "source": label["source"],
                        "observedAt": label["observedAt"],
                    } },
                })
            })
            .collect();
        let peer = self.peer(jid).map(|chat| chat.jid.as_str());
        let side = |server: &str| {
            [Some(jid), peer]
                .into_iter()
                .flatten()
                .find(|jid| jid.ends_with(server))
        };
        let (pn, lid) = (side("@s.whatsapp.net"), side("@lid"));
        let evidence: Vec<Value> = peer
            .map(|_| json!({ "pn": pn, "lid": lid, "source": "contacts.upsert", "observedAt": 1_700_000_000_000_u64 }))
            .into_iter()
            .collect();
        json!({
            "jid": jid,
            "source": "local",
            "historical": true,
            "phone": summary["phone"],
            "mapping": {
                "status": summary["mapping"].as_str().unwrap_or("unknown"),
                "pn": pn, "lid": lid, "evidence": evidence,
            },
            "verification": { "status": "unknown", "source": null, "observedAt": null },
            "contacts": contacts,
        })
    }
}

impl Chat {
    fn timestamp(&self) -> Option<u64> {
        self.messages[0]["timestamp"].as_u64()
    }

    fn view(&self) -> Value {
        let incoming = self
            .messages
            .iter()
            .find(|message| message["fromMe"] == false && message["stubType"].is_null());
        json!({
            "jid": self.jid,
            "name": self.name,
            "archived": self.archived,
            "unread": self.unread,
            // The runtime only knows this number when it is zero.
            "unreadCount": (self.unread == Some(false)).then_some(0),
            "pending": {},
            "latestIncoming": incoming.map(|message| json!({
                "id": message["id"], "timestamp": message["timestamp"], "available": true,
            })),
            "observedAt": self.timestamp().map(|at| at * 1000),
            "activity": { "timestamp": self.timestamp(), "source": "message.messageTimestamp" },
        })
    }

    fn last_message(&self) -> Value {
        self.messages
            .iter()
            .find(|message| message["stubType"].is_null())
            .map_or(Value::Null, |message| {
                json!({
                    "id": message["id"],
                    "fromMe": message["fromMe"],
                    "timestamp": message["timestamp"],
                    "contentType": message["contentType"],
                })
            })
    }
}

fn is_person(jid: &str) -> bool {
    jid.ends_with("@s.whatsapp.net") || jid.ends_with("@lid")
}

/// The CLI's state filters: a value, `unknown`, or `not-true`, which keeps unknown.
fn matches(filter: &Value, state: Option<bool>) -> bool {
    match filter {
        Value::Bool(wanted) => state == Some(*wanted),
        Value::String(filter) if filter == "not-true" => state != Some(true),
        Value::String(_) => state.is_none(),
        _ => true,
    }
}

fn label(field: &str, value: &str, jid: &str) -> Value {
    json!({
        "field": field, "value": value, "jid": jid,
        "source": "contacts.upsert", "observedAt": 1_700_000_000_000_u64,
    })
}

fn contact(jid: Option<&str>, mapping: &str, labels: Vec<Value>) -> Value {
    let phone = jid.and_then(|jid| Some(format!("+{}", jid.strip_suffix("@s.whatsapp.net")?)));
    json!({ "phone": phone, "mapping": mapping, "labels": labels })
}

fn message_id(jid: &str, index: impl std::fmt::Display) -> String {
    let chat = jid.split('@').next().unwrap_or_default();
    format!("FICTICIA-{chat}-{index}")
}

fn message(
    jid: &str,
    id: &str,
    own: bool,
    participant: Option<String>,
    at: u64,
    content: Value,
) -> Value {
    let mut message = json!({
        "jid": jid,
        "id": message_id(jid, id),
        "fromMe": own,
        "participant": participant,
        "timestamp": at,
        "deletion": { "status": "unknown", "source": null, "observedAt": null },
        "text": null,
        "contentType": "conversation",
        "stubType": null,
        "status": null,
        "quote": null,
        "contacts": null,
        "media": null,
        "reactions": [],
        "editOf": null,
    });
    for (field, value) in content.as_object().into_iter().flatten() {
        message[field] = value.clone();
    }
    message
}

pub type Shared = Arc<Mutex<World>>;

/// Creates the private socket of one account and answers on it until dropped.
pub fn listen(socket: &Path) -> io::Result<UnixListener> {
    let listener = UnixListener::bind(socket)?;
    std::fs::set_permissions(socket, PermissionsExt::from_mode(0o600))?;
    Ok(listener)
}

pub async fn serve(listener: UnixListener, world: Shared) {
    while let Ok((stream, _)) = listener.accept().await {
        let world = world.clone();
        tokio::spawn(async move {
            let _ = reply(stream, &world).await;
        });
    }
}

async fn reply(mut stream: UnixStream, world: &Shared) -> io::Result<()> {
    let mut line = String::new();
    BufReader::new((&mut stream).take(128 * 1024))
        .read_line(&mut line)
        .await?;
    let mut answer = world
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .answer(&line)
        .to_string();
    answer.push('\n');
    stream.write_all(answer.as_bytes()).await
}
