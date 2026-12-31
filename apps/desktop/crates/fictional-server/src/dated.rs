//! `messages-since` and `message-days`: a conversation read by date, and one of some years.

use std::collections::BTreeSet;

use serde_json::{Value, json};

use crate::{Chat, World, message};

const DAY: i64 = 86_400;

/// How far ahead of UTC a zone is, in seconds. Only the zones without a change of hour that this
/// project is tested in: any other is one that the runtime does not know.
fn ahead(zone: &str) -> Option<i64> {
    let hours = match zone {
        "UTC" | "Etc/UTC" | "GMT" => 0,
        "America/Sao_Paulo" => -3,
        // Its sign is the other way around.
        _ => -zone.strip_prefix("Etc/GMT")?.parse::<i64>().ok()?,
    };
    Some(hours * 3600)
}

/// Days since 1970 of a date, or the date of such a day (Howard Hinnant's `civil_from_days`).
fn day_of(date: &str) -> Option<i64> {
    let mut parts = date.splitn(3, '-').map(|part| part.parse::<i64>().ok());
    let (year, month, day) = (parts.next()??, parts.next()??, parts.next()??);
    let year = if month <= 2 { year - 1 } else { year };
    let of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let of_era = year % 400 * 365 + year % 400 / 4 - year % 400 / 100 + of_year;
    Some(year / 400 * 146_097 + of_era - 719_468)
}

fn date_of(day: i64) -> String {
    let day = day + 719_468;
    let of_era = day % 146_097;
    let year = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year + year / 4 - year / 100);
    let part = (5 * of_year + 2) / 153;
    let month = if part < 10 { part + 3 } else { part - 9 };
    let year = year + day / 146_097 * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{:02}",
        of_year - (153 * part + 2) / 5 + 1
    )
}

/// The second of `2026-12-18`, there, or of `2026-12-18T09:00:00.000Z`.
fn second_of(since: &str, ahead: i64) -> Option<i64> {
    let day = day_of(since.get(..10)?)? * DAY;
    let Some(clock) = since[10..].strip_prefix('T') else {
        return Some(day - ahead);
    };
    let mut parts = clock
        .get(..8)?
        .split(':')
        .map(|part| part.parse::<i64>().ok());
    Some(day + parts.next()?? * 3600 + parts.next()?? * 60 + parts.next()??)
}

fn at(message: &Value) -> i64 {
    message["timestamp"].as_i64().unwrap_or(0)
}

fn place(message: Option<&&Value>) -> Value {
    message.map_or(Value::Null, |message| {
        json!(format!("@{}", message["id"].as_str().unwrap_or_default()))
    })
}

impl World {
    /// The answer of either, or `None` for a time zone that it does not know.
    pub(crate) fn dated(&self, request: &Value, named: Option<&Chat>) -> Option<Value> {
        let ahead = ahead(request["timeZone"].as_str()?)?;
        let messages = self.newest_first(named);
        if let Some(month) = request["month"].as_str() {
            let days: BTreeSet<u32> = messages
                .into_iter()
                .map(|message| date_of((at(message) + ahead).div_euclid(DAY)))
                .filter_map(|day| day.strip_prefix(month)?.strip_prefix('-')?.parse().ok())
                .collect();
            return Some(json!({
                "timeZone": request["timeZone"], "days": days, "coverage": "local",
            }));
        }
        let since = second_of(request["since"].as_str()?, ahead)?;
        let from = messages.partition_point(|message| at(message) >= since);
        let mut answer = self.newer(request, &messages[..from]);
        answer["since"] = request["since"].clone();
        // The place just after the older ones, or the end of the conversation.
        answer["before"] = match (messages.get(from), messages[..from].last()) {
            (None, _) => Value::Null,
            (_, None) => json!("@"),
            (_, first) => place(first),
        };
        Some(answer)
    }

    /// The oldest of these, which come newest first, in the order they were sent.
    pub(crate) fn newer(&self, request: &Value, messages: &[&Value]) -> Value {
        let limit = request["limit"].as_u64().unwrap_or(20) as usize;
        let page: Vec<&Value> = messages.iter().rev().take(limit).copied().collect();
        let truncated = page.len() < messages.len();
        json!({
            "jid": request["jid"], "truncated": truncated, "coverage": "local",
            "next": place(page.last().filter(|_| truncated)),
            "messages": page
                .into_iter()
                .map(|message| self.drawn(request, message))
                .collect::<Vec<Value>>(),
        })
    }

    /// Puts so many messages of the two years before in a chat, on one day of every two.
    pub fn grow_old(&mut self, name: &str, count: usize) -> bool {
        let Some(chat) = self.chats.iter_mut().find(|chat| {
            let named = chat.name.as_deref().or(chat.contact["name"].as_str());
            named.is_some_and(|known| known.contains(name))
        }) else {
            return false;
        };
        let oldest = chat.messages.last().map_or(0, at).div_euclid(DAY);
        let each = count.div_ceil(365).max(1);
        for index in 0..count {
            let day = oldest - 1 - 2 * (index / each) as i64;
            // From 22h back to 12h in UTC, the same day in most of the world.
            let second = 22 * 3600 - (index % each * 36_000 / each) as i64;
            let own = index.is_multiple_of(3);
            let text = json!({ "text": format!("Lembrança {}", count - index) });
            let id = format!("antiga-{index}");
            let author = (chat.jid.ends_with("@g.us") && !own)
                .then(|| format!("{}@s.whatsapp.net", self.number));
            chat.messages.push(message(
                &chat.jid,
                &id,
                own,
                author,
                (day * DAY + second).unsigned_abs(),
                text,
            ));
        }
        self.log("messages.upsert", json!({}));
        true
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{date_of, day_of, second_of};
    use crate::World;

    #[test]
    fn a_date_is_a_day_and_back() {
        assert_eq!(day_of("1970-01-01"), Some(0));
        for day in [0, 59, 789, 11_016, 19_782, 20_818] {
            assert_eq!(day_of(&date_of(day)), Some(day));
        }
        assert_eq!(date_of(19_782), "2024-02-29");
        assert_eq!(second_of("1970-01-02T01:02:03.000Z", 0), Some(90_123));
        assert_eq!(second_of("1970-01-02", -10_800), Some(97_200));
    }

    #[test]
    fn a_conversation_is_read_from_a_day_both_ways() {
        let [mut world, _] = World::pair();
        assert!(world.grow_old("Clube do Bal", 900));
        let ask = |mut request: Value| {
            request["jid"] = world
                .chats
                .iter()
                .find(|chat| chat.messages.len() > 900 && chat.jid.ends_with("@g.us"))
                .map(|chat| json!(chat.jid))
                .unwrap();
            world.answer(&request.to_string())["data"].clone()
        };
        let texts = |page: &Value| -> Vec<Value> {
            page["messages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|one| one["id"].clone())
                .collect()
        };
        let first = ask(json!({
            "command": "messages-since", "since": "1970-01-01", "timeZone": "UTC", "limit": 1,
        }));
        assert_eq!(first["before"], Value::Null);
        let start = first["messages"][0]["timestamp"]
            .as_i64()
            .unwrap()
            .div_euclid(super::DAY);
        let day = date_of(start + 100);
        let days = ask(json!({
            "command": "message-days", "month": &day[..7], "timeZone": "UTC",
        }));
        let days: Vec<u64> = days["days"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_u64)
            .collect();
        assert!(days.contains(&day[8..].parse().unwrap()));
        // One of every two.
        assert!(days.windows(2).all(|two| two[1] - two[0] == 2), "{days:?}");

        let page = ask(json!({
            "command": "messages-since", "since": day, "timeZone": "UTC", "limit": 100,
        }));
        let mut ids = texts(&page);
        ids.reverse();
        let (mut next, mut before) = (page["next"].clone(), page["before"].clone());
        while !next.is_null() {
            let page =
                ask(json!({ "command": "messages", "limit": 100, "offset": 0, "afterId": next }));
            for id in texts(&page) {
                ids.insert(0, id);
            }
            next = page["next"].clone();
        }
        while !before.is_null() {
            let page = ask(
                json!({ "command": "messages", "limit": 100, "offset": 0, "beforeId": before }),
            );
            ids.extend(texts(&page));
            before = page["next"].clone();
        }
        let mut all: Vec<Value> = Vec::new();
        loop {
            let page = ask(json!({ "command": "messages", "limit": 100, "offset": all.len() }));
            let page = page.as_array().unwrap();
            if page.is_empty() {
                break;
            }
            all.extend(page.iter().map(|one| one["id"].clone()));
        }
        assert_eq!(ids, all);
    }
}
