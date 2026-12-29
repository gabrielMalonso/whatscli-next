//! Invented accounts that answer like a whatscli-next runtime. No name, number or message
//! here belongs to anyone: the numbers are reserved for fiction (+1 202 555 01xx).

mod forwarding;
mod listing;
mod media;
mod notices;
mod phone;
mod pictures;
mod pinning;
mod queue;
mod sending;
mod starring;
mod uploading;
mod waiting;

use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::watch;

pub use sending::Mood;
pub use waiting::MAX_WAITS;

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
const LONG_NAMES: [&str; 2] = [
    "Supercalifragilisticoexpialidocioso_da_Silva_Sem_Nenhum_Espaco_No_Nome_Inteiro_Para_Ver_Se_Passa_Da_Janela_Do_Aplicativo",
    "Dona Maria das Dores Imaginárias do Perpétuo Socorro dos Botões Perdidos de Santo Antônio do Farol de Chocolate e Companhia Limitada",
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

/// Messages of the longest chat, to try how the app handles thousands.
const LONG: usize = 4000;

/// One invented account and everything its runtime would have stored.
pub struct World {
    /// Digits of the account's number.
    pub number: String,
    pub name: &'static str,
    base: u32,
    chats: Vec<Chat>,
    journal: Vec<Value>,
    received: usize,
    /// Every recorded send, by key.
    requests: Vec<Value>,
    /// The files that were sent, by the ID of their message.
    sent: Vec<(String, &'static [u8])>,
    mood: Mood,
    /// The changes of chats that WhatsApp did not answer yet, and whether the runtime has them.
    waiting: Vec<queue::Change>,
    queue: bool,
    /// Whether the account shows and sees who read, in direct chats.
    read_receipts: bool,
    online: bool,
    /// Heard by the requests that wait for an event, and how many do.
    logged: watch::Sender<()>,
    waits: usize,
    stopping: bool,
    pid: u32,
    /// Its own picture: one of the faces.
    face: Option<usize>,
}

struct Chat {
    jid: String,
    name: Option<String>,
    contact: Value,
    unread: Option<bool>,
    /// Marked unread, so the runtime gives no number.
    by_hand: bool,
    archived: Option<bool>,
    /// When, in milliseconds.
    pinned: Option<u64>,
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
            // Some have one line and others two.
            if count > 0 {
                chat.messages[0]["text"] = json!(TEXTS[(index / 9) as usize % TEXTS.len()]);
            }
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
            requests: Vec::new(),
            sent: Vec::new(),
            mood: Mood::Normal,
            waiting: Vec::new(),
            queue: true,
            read_receipts: true,
            online: true,
            logged: watch::Sender::default(),
            waits: 0,
            stopping: false,
            pid: std::process::id(),
            face: (base == 100).then_some(0),
        };
        for (index, person) in NAMES.iter().enumerate() {
            let jid = pn(base + 1 + index as u32);
            // Names of the longest kind, only in the second account.
            let person = match index {
                0 if base != 100 => LONG_NAMES[0],
                1 if base != 100 => LONG_NAMES[1],
                _ => person,
            };
            let label = label("name", person, &jid);
            // The first person also has a LID chat, below.
            let mapping = if index == 0 { "known" } else { "unknown" };
            let contact = contact(Some(&jid), mapping, vec![label]);
            let count = match index {
                0 => 240,
                1 => 90,
                2 => LONG,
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
        let labels = vec![label(
            "name",
            if base == 100 { NAMES[0] } else { LONG_NAMES[0] },
            &first,
        )];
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
        world.add_samples(pn(base + 23), 70);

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
        // The same person writes to both accounts: two chats that are never one. Old, at the end.
        let both = pn(190);
        let labels = vec![label("name", "Vera dos Dois Balcões", &both)];
        let person = contact(Some(&both), "unknown", labels);
        world.add(&both, None, person, 6, 4000);
        let chat = world.chats.last_mut().expect("just added");
        chat.unread = Some(false);
        chat.archived = Some(false);
        // Most people have their answer: there the account wrote last. The samples stay whole.
        let samples = pn(base + 23);
        for chat in &mut world.chats {
            let read = chat.unread == Some(false) && chat.archived != Some(true);
            let person = !chat.jid.ends_with("@g.us") && chat.jid != samples;
            let own = chat.messages.iter().position(|row| row["fromMe"] == true);
            if let Some(own) = own.filter(|_| read && person) {
                chat.messages.drain(..own);
            }
        }
        // Two photos that wait for an answer.
        media::photos(&mut world.chats[7].messages[..2]);
        world.log("connection", json!({ "connection": "open" }));
        // Sent by an agent: an old message, and one that is the last of its chat.
        for (person, index) in [(2, 1), (3, 4)] {
            let jid = pn(base + person);
            let id = message_id(&jid, index);
            let key = format!("agente-ficticio-{base}-{person}");
            world.log_send(&key, &jid, id);
        }
        world.log_agents();
        world
    }

    /// What was recorded for a key, with its message.
    fn request(&self, key: &str) -> Option<Value> {
        if let Some(request) = self.requests.iter().find(|row| row["key"] == key) {
            return Some(request.clone());
        }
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
        self.logged.send_replace(());
    }

    fn log_send(&mut self, key: &str, jid: &str, id: String) {
        self.log(
            "operation-attempt",
            json!({ "key": key, "kind": "send", "jid": jid, "messageId": id }),
        );
    }

    /// Agents sent some of the account's messages, more than one journal page of them, and
    /// the terminal interface sent others, which are the owner's.
    fn log_agents(&mut self) {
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
                sends.push((format!("{sender}-{id}"), chat.jid.clone(), id));
            }
        }
        for (key, jid, id) in sends {
            self.log_send(&key, &jid, id);
        }
    }

    /// A chat with one message of each kind the runtime can describe.
    fn add_samples(&mut self, jid: String, ago: u64) {
        let deletion = |source: &str| {
            json!({
                "contentType": null,
                "deletion": { "status": if source == "revoke" { "deleted" } else { "unknown" }, "source": source, "observedAt": now() * 1000 },
            })
        };
        let card = |name: &str| {
            json!({
                "displayName": name, "name": name,
                "phones": ["+1 202 555 0199"], "state": "available",
            })
        };
        let quote = |participant: &str, state: &str, text: Value, kind: Value| {
            json!({
                "reference": { "jid": jid, "id": message_id(&jid, 0), "participant": participant },
                "source": "embedded", "state": state, "text": text, "contentType": kind,
            })
        };
        let me = pn(self.base);
        let lid = |last: u16| format!("9000{}00{last}@lid", self.base);
        let mentioned = json!([lid(2), pn(self.base + 2), lid(1)]);
        let invitation = format!(
            "Venham @9000{0}002, @1202555{1:04} e @9000{0}001!",
            self.base,
            self.base + 2
        );
        let mut quoted = quote(&jid, "available", json!(invitation), json!("conversation"));
        quoted["mentions"] = mentioned.clone();
        let captioned = |mut content: Value, text: &str| {
            content["text"] = json!(text);
            content
        };
        let forwarded = |mut content: Value| {
            content["forwarded"] = json!(true);
            content
        };
        let answer = |text: &str, to: usize, kind: &str| {
            let mut quote = quote(&jid, "available", Value::Null, json!(kind));
            quote["reference"]["id"] = json!(message_id(&jid, to));
            json!({ "text": text, "contentType": "extendedTextMessage", "quote": quote })
        };
        let samples: Vec<(bool, Value)> = vec![
            (false, json!({ "contentType": null, "stubType": 39 })),
            (false, json!({ "contentType": null, "stubType": 132 })),
            (
                false,
                json!({ "text": "Formatos: *negrito*, _itálico_, ~riscado~, *_os dois_*, `código` e ```mais código```.\nMas 2*3*4 e nome_de_arquivo ficam como estão." }),
            ),
            (
                true,
                json!({ "status": 0, "text": "Lista de compras:\n- balões\n- *fita* azul\n- cola\n\nOrdem:\n1. cortar\n2. colar\n\n> texto citado à mão\n\n```\nfn main() {\n    println!(\"oi\");\n}\n```" }),
            ),
            (false, json!({ "text": invitation, "mentions": mentioned })),
            (
                false,
                json!({ "text": "Endereço: https://exemplo.invalid/caminho_com_sublinhado?x=1. Sem http: www.example.com/pagina, example.org e fulano@example.com, mas não arquivo.pdf." }),
            ),
            (
                false,
                captioned(
                    media::tall(),
                    "Uma foto com *legenda*, comprida o bastante para passar da largura da foto e quebrar",
                ),
            ),
            (true, forwarded(media::wide())),
            (
                false,
                captioned(media::tall(), "Só o celular ainda tem esta"),
            ),
            (false, captioned(media::wide(), "Esta não existe mais")),
            (false, captioned(media::wide(), "Esta falha no meio")),
            (true, captioned(media::tall(), "Esta demora")),
            (
                false,
                json!({
                    "contentType": "imageMessage",
                    "media": { "mimetype": "image/jpeg", "fileName": null, "bytes": 90_000, "viewOnce": true },
                }),
            ),
            (true, media::clip()),
            (
                false,
                captioned(media::large_clip(), "Um vídeo de 40 MB, com *legenda*"),
            ),
            (false, captioned(media::clip(), "Esta demora")),
            (false, media::gif()),
            (false, media::video_note()),
            (false, media::broken_clip()),
            (false, media::received(media::voice(false), false)),
            (false, media::received(media::voice(true), true)),
            (true, media::song()),
            (false, media::broken_voice()),
            (
                true,
                media::paper(
                    "relatorio-ficticio-com-um-nome-de-arquivo-bem-comprido-para-quebrar.pdf",
                ),
            ),
            (false, captioned(media::paper("lento.pdf"), "Esta demora")),
            (
                false,
                captioned(media::paper("antigo.pdf"), "Só o celular ainda tem este"),
            ),
            (false, media::pretender()),
            (false, media::sheet()),
            (false, captioned(media::long_sheet(), "Esta demora")),
            (false, media::sticker()),
            (true, media::sticker()),
            (
                false,
                json!({
                    "contentType": "lottieStickerMessage",
                    "media": { "mimetype": "application/was", "fileName": null, "bytes": null },
                }),
            ),
            (
                false,
                json!({
                    "contentType": "contactMessage",
                    "contacts": { "source": "shared-content", "state": "available", "cards": [card("Robô Limonada")] },
                }),
            ),
            (
                false,
                json!({
                    "contentType": "contactsArrayMessage",
                    "contacts": { "source": "shared-content", "state": "available", "cards": [card("Robô Limonada"), card("Dragão Pijama")] },
                }),
            ),
            (false, json!({ "contentType": "locationMessage" })),
            (false, json!({ "contentType": "pollCreationMessageV3" })),
            (false, json!({ "contentType": "eventMessage" })),
            (
                true,
                json!({ "status": 1, "text": "Resposta à própria mensagem", "contentType": "extendedTextMessage",
                    "quote": quote(&me, "available", json!("O *começo* de uma mensagem longa, que a citação corta depois de duas linhas para não ocupar a tela inteira com o texto de outra mensagem, como faz o aplicativo do celular."), json!("conversation")) }),
            ),
            (
                false,
                json!({ "text": "Resposta ao convite", "contentType": "extendedTextMessage", "quote": quoted }),
            ),
            // Of the message with this number in this list.
            (false, answer("Resposta a uma foto", 6, "imageMessage")),
            (false, answer("Resposta a um áudio", 20, "audioMessage")),
            (true, answer("Resposta a um PDF", 23, "documentMessage")),
            (false, answer("Resposta a um contato", 32, "contactMessage")),
            (
                false,
                answer("Resposta a algo que não está aqui", 9999, "videoMessage"),
            ),
            (false, media::program()),
            (true, media::invitation()),
            (false, media::slides()),
            (true, media::archive()),
            (
                false,
                captioned(
                    media::drawing(),
                    "O farol de chocolate, agora com três andares e uma varanda",
                ),
            ),
            (
                false,
                forwarded(json!({ "text": "Uma notícia *fictícia*" })),
            ),
            (
                true,
                json!({ "text": "Texto corrigido depois", "edited": true }),
            ),
            (
                false,
                json!({ "text": "Resposta a algo apagado", "contentType": "extendedTextMessage",
                    "quote": quote(&jid, "deleted", Value::Null, Value::Null) }),
            ),
            (
                false,
                json!({ "text": "Texto corrigido", "editOf": { "jid": jid, "id": "FICTICIA-sem-original", "participant": null } }),
            ),
            (false, forwarded(deletion("revoke"))),
            (true, deletion("chat-delete-boundary")),
            (false, json!({ "contentType": null, "stubType": 2 })),
            (
                true,
                json!({ "status": 4, "text": "Várias reações", "reactions": [
                    { "emoji": "👍", "fromMe": false, "sender": jid, "timestamp": now() },
                    { "emoji": "👍", "fromMe": true, "sender": null, "timestamp": now() },
                    { "emoji": "🎈", "fromMe": false, "sender": null, "timestamp": now() },
                ] }),
            ),
            (
                false,
                json!({ "text": "👍", "contentType": "reactionMessage" }),
            ),
            (
                false,
                json!({ "text": "Invertida: \u{202e}odnum álo\u{202c} — e em hebraico: שלום עולם" }),
            ),
            (false, json!({ "text": "🎈" })),
        ];
        let label = label("name", "Mostruário de Mensagens", &jid);
        self.add(
            &jid,
            None,
            contact(Some(&jid), "unknown", vec![label]),
            0,
            ago,
        );
        let latest = now() - ago * 60;
        let count = samples.len();
        let rows = samples
            .into_iter()
            .enumerate()
            .map(|(index, (own, content))| {
                let at = latest - (count - 1 - index) as u64 * 45;
                let mut row = message(&jid, &index.to_string(), own, None, at, content);
                if own && row["status"].is_null() {
                    row["status"] = json!(3);
                }
                row
            });
        let mut rows: Vec<Value> = rows.collect();
        rows.reverse();
        if let Some(chat) = self.chats.last_mut() {
            chat.messages = rows;
        }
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
            by_hand: false,
            archived: None,
            pinned: None,
            messages,
        });
    }

    /// The `index`-th message of a chat: mostly text, with one of each kind now and then.
    fn message(&self, jid: &str, index: usize, at: u64, before: &[Value]) -> Value {
        let own = index % 3 == 1;
        let author = jid
            .ends_with("@g.us")
            .then(|| pn(self.base + if own { 0 } else { 1 + index as u32 % 7 }));
        let content = match index % 17 {
            4 => {
                let mut photo = if index.is_multiple_of(2) {
                    media::tall()
                } else {
                    media::wide()
                };
                if index.is_multiple_of(3) {
                    photo["text"] = json!("A vitrine nova");
                }
                photo
            }
            7 => media::voice(index.is_multiple_of(2)),
            10 => media::paper("catalogo-ficticio.pdf"),
            13 => media::clip(),
            15 => media::sticker(),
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
            // In a group nobody knows whether everyone did.
            if jid.ends_with("@g.us") {
                message["status"] = json!(2);
                if !index.is_multiple_of(4) {
                    message["receipts"] = json!({ "delivered": 3, "read": index % 4 - 1 });
                }
            } else {
                phone::see(&mut message, index % 3, at);
            }
        }
        if index % 8 == 2 {
            message["reactions"] = json!([
                { "emoji": "❤️", "fromMe": !own, "sender": null, "timestamp": at + 60 }
            ]);
            if jid.ends_with("@g.us") {
                let by = |sender: String, emoji: &str| json!({ "emoji": emoji, "fromMe": false, "sender": sender, "timestamp": at + 70 });
                message["reactions"] = json!([
                    by(pn(self.base + 2), "👍"), by(pn(self.base + 22), "❤️"),
                    by(format!("9000{}001@lid", self.base), "👍"),
                    { "emoji": "👍", "fromMe": true, "sender": pn(self.base), "timestamp": at + 60 },
                ]);
            }
        }
        message
    }

    /// A message arrives now, as a runtime stores and journals a live one. Returns its chat.
    pub fn receive(&mut self, text: Option<&str>) -> String {
        // The fourth person first: that chat is already unread; the next ones are not.
        self.receive_in(3 + self.received % 9, text)
    }

    /// The same in the newest chat with `name` in its name or JID; an empty one fits all.
    pub fn receive_from(&mut self, name: &str, text: Option<&str>) -> Option<String> {
        let index = self.chat_named(name)?;
        Some(self.receive_in(index, text))
    }

    fn chat_named(&self, name: &str) -> Option<usize> {
        let shown = |chat: &&(usize, &Chat)| !chat.1.last_message().is_null();
        let mut chats = self.chats.iter().enumerate().collect::<Vec<_>>();
        chats.sort_by_key(|(_, chat)| std::cmp::Reverse(chat.timestamp()));
        let (index, _) = chats.iter().filter(shown).find(|(_, chat)| {
            chat.jid.contains(name)
                || chat
                    .name
                    .as_deref()
                    .is_some_and(|title| title.contains(name))
                || chat.contact["labels"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|label| {
                        label["value"]
                            .as_str()
                            .is_some_and(|value| value.contains(name))
                    })
        })?;
        Some(*index)
    }

    fn receive_in(&mut self, index: usize, text: Option<&str>) -> String {
        self.received += 1;
        let id = format!("nova-{}", self.received);
        let text = text.unwrap_or("Mensagem nova, inventada agora mesmo.");
        let person = pn(self.base + 1);
        let chat = &mut self.chats[index];
        let author = chat.jid.ends_with("@g.us").then_some(person);
        let content = json!({ "text": text });
        let message = message(&chat.jid, &id, false, author, now(), content);
        let key = json!({
            "remoteJid": chat.jid, "id": message["id"], "fromMe": false,
            "participant": message["participant"],
        });
        chat.messages.insert(0, message);
        chat.unread = Some(true);
        chat.by_hand = false;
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
        if self.stopping && request["command"] != "status" {
            let mut answer = refuse("PRECONDITION_FAILED", "Daemon is stopping");
            answer["details"] = json!({ "reason": "runtime-stopping" });
            return answer;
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
        let mut joined = None;
        let data = match text("command") {
            "status" => self.status(),
            "chat" => {
                peer = self.linked_peer(text("jid"));
                chat(text("jid")).map_or(Value::Null, |chat| self.view(chat))
            }
            "contact" => self.contact(text("jid")),
            _ if self.mood == Mood::Older && listing::is_newer(&request) => {
                return refuse("INVALID_ARGUMENT", "Unknown include");
            }
            "chats" => self.list(&request),
            "messages" => {
                peer = self.linked_peer(text("jid"));
                let named = chat(text("jid"));
                joined = named.and_then(|chat| self.joined(chat));
                self.messages(&request, named)
            }
            "pinned-messages" => self.pinned_messages(text("jid")),
            "profile-pictures" if self.mood != Mood::Older => self.pictures(&request["jids"]),
            "search" | "starred" => page(self.found(&request)),
            "group" => match self.group(text("jid"), request["members"] == true) {
                Some(group) => group,
                None => return refuse("PRECONDITION_FAILED", "WhatsApp is not connected"),
            },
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
            "download" => match self.download(&request) {
                Ok(data) => data,
                Err((code, reason)) => {
                    let mut answer = refuse(code, reason);
                    answer["details"] = json!({ "reason": reason });
                    return answer;
                }
            },
            "request" => self.request(text("key")).unwrap_or_default(),
            _ => return refuse("INVALID_ARGUMENT", "Unknown command"),
        };
        let mut response = json!({
            "id": id,
            "ok": true,
            "data": data,
            "running": true,
            "pid": self.pid,
            "connection": if self.online { "open" } else { "close" },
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
        if let Some(joined) = joined {
            response["joined"] = joined;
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
            "readReceipts": self.read_receipts,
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

    /// The other half of a proven person, whose chats the runtime answers as one.
    fn other(&self, chat: &Chat) -> Option<&Chat> {
        (chat.contact["mapping"] == "known")
            .then(|| self.peer(&chat.jid))
            .flatten()
    }

    /// The half with the newest message, which answers for the state of both.
    fn active<'a>(&'a self, chat: &'a Chat) -> &'a Chat {
        self.other(chat)
            .filter(|other| other.timestamp() > chat.timestamp())
            .unwrap_or(chat)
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
            .chain(self.about(jid))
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

fn is_person(jid: &str) -> bool {
    jid.ends_with("@s.whatsapp.net") || jid.ends_with("@lid")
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
    let request: Value = serde_json::from_str(&line).unwrap_or_default();
    if request["command"] == "send-media" {
        return uploading::receive(&mut stream, &request, world).await;
    }
    let lock = || world.lock().unwrap_or_else(PoisonError::into_inner);
    let waits = !request["waitMs"].is_null() && lock().mood != Mood::Older;
    if request["command"] == "events" && waits {
        return waiting::answer(&mut stream, &line, &request, world).await;
    }
    let sends = request["command"] == "send" || request["command"] == "forward";
    let answer = if sending::is_action(&request) {
        let mood = lock().mood;
        // A sent message is listed before its answer; a reaction or mark shows once accepted.
        // One that is queued is answered at once.
        let queued = request["queued"] == true && lock().queue;
        if let Mood::Slow(seconds) = mood
            && !sends
            && !queued
        {
            tokio::time::sleep(Duration::from_secs(seconds)).await;
        }
        let answer = lock().act(&request);
        sending::follow(world);
        if queued {
            queue::follow(world, &request, mood);
        }
        if let Mood::Slow(seconds) = mood
            && sends
        {
            tokio::time::sleep(Duration::from_secs(seconds)).await;
        }
        answer
    } else {
        Some(lock().answer(&line))
    };
    let Some(answer) = answer else { return Ok(()) };
    stream.write_all(format!("{answer}\n").as_bytes()).await?;
    let file = lock().file(&line);
    match file {
        Some(file) if answer["ok"] == true => media::stream(&mut stream, &answer["id"], file).await,
        _ => Ok(()),
    }
}
