//! What the person changes in the accounts file from the app. The rest of the file, which can also
//! be written by hand, stays as it is.

use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use serde_json::{Map, Value, json};

use crate::private::{self, Unread};
use crate::protocol::Fault;
use crate::saved;
use crate::settings::{MAX_BYTES, parse};

pub(crate) struct Roster {
    /// `None` keeps the changes only while the app runs.
    path: Option<PathBuf>,
    writing: Mutex<()>,
}

impl Roster {
    pub fn new(path: Option<PathBuf>) -> Self {
        Self {
            path,
            writing: Mutex::default(),
        }
    }

    /// Nothing changes when the file is not as the app can read it, before or after.
    fn edit(&self, change: impl FnOnce(&mut Vec<Value>) -> Result<(), Fault>) -> Result<(), Fault> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        let mut root = match private::read(path, MAX_BYTES) {
            Ok(text) => {
                parse(&text).map_err(|_| Fault::NotKept)?;
                serde_json::from_str(&text).map_err(|_| Fault::NotKept)?
            }
            Err(Unread::Missing) => json!({ "accounts": [] }),
            Err(_) => return Err(Fault::NotKept),
        };
        let rows = root["accounts"].as_array_mut().ok_or(Fault::NotKept)?;
        change(rows)?;
        let text = serde_json::to_string_pretty(&root).map_err(|_| Fault::NotKept)?;
        parse(&text).map_err(|_| Fault::NotAllowed)?;
        saved::write_private(path, text.as_bytes()).map_err(|_| Fault::NotKept)
    }

    /// Gives a field of an account another value, or takes it out with `None`.
    pub fn set(&self, number: &str, field: &str, value: Option<Value>) -> Result<(), Fault> {
        self.edit(|rows| {
            let row = rows.iter_mut().find(|row| is_of(row, number));
            if let Some(row) = row.and_then(Value::as_object_mut) {
                put(row, field, value);
            }
            Ok(())
        })
    }

    /// Puts a new account after the others.
    pub fn add(&self, row: Value) -> Result<(), Fault> {
        self.edit(|rows| {
            rows.push(row);
            Ok(())
        })
    }

    pub fn remove(&self, number: &str) -> Result<(), Fault> {
        self.edit(|rows| {
            rows.retain(|row| !is_of(row, number));
            Ok(())
        })
    }

    /// Puts the accounts in this order, each as it is written. Nothing changes unless these are
    /// all the accounts of the file, each one once.
    pub fn arrange(&self, numbers: &[String]) -> Result<(), Fault> {
        self.edit(|rows| {
            let mut left = rows.clone();
            let mut arranged = Vec::with_capacity(left.len());
            for number in numbers {
                let place = left.iter().position(|row| is_of(row, number));
                arranged.push(left.remove(place.ok_or(Fault::NotAllowed)?));
            }
            if !left.is_empty() {
                return Err(Fault::NotAllowed);
            }
            *rows = arranged;
            Ok(())
        })
    }
}

fn put(row: &mut Map<String, Value>, field: &str, value: Option<Value>) {
    match value {
        Some(value) => drop(row.insert(field.to_owned(), value)),
        None => drop(row.remove(field)),
    }
}

fn is_of(row: &Value, number: &str) -> bool {
    row["expectAccount"]
        .as_str()
        .is_some_and(|value| value.trim_start_matches('+') == number)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::private::TemporaryDirectory;

    const EXAMPLE: &str = include_str!("../../../docs/accounts.example.json");
    const ONE: &str = "12025550100";

    #[test]
    fn one_field_changes_and_the_rest_of_the_file_stays() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("accounts.json");
        fs::write(&path, EXAMPLE).unwrap();
        fs::set_permissions(&path, PermissionsExt::from_mode(0o600)).unwrap();
        let roster = Roster::new(Some(path.clone()));
        let read = || -> Value { serde_json::from_slice(&fs::read(&path).unwrap()).unwrap() };
        let mut expected: Value = serde_json::from_str(EXAMPLE).unwrap();

        roster.set(ONE, "active", Some(false.into())).unwrap();
        expected["accounts"][0]["active"] = false.into();
        assert_eq!(read(), expected);
        assert!(!parse(&fs::read_to_string(&path).unwrap()).unwrap()[0].active);
        roster.set(ONE, "active", None).unwrap();
        assert_eq!(read(), serde_json::from_str::<Value>(EXAMPLE).unwrap());
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);

        // What the app could not open again is not written.
        let refused = roster.set(ONE, "name", Some("".into()));
        assert_eq!(refused, Err(Fault::NotAllowed));
        assert_eq!(read(), serde_json::from_str::<Value>(EXAMPLE).unwrap());

        for number in [ONE, "12025550150", "12025550199"] {
            roster.remove(number).unwrap();
        }
        assert_eq!(parse(&fs::read_to_string(&path).unwrap()), Ok(Vec::new()));

        // Damaged by hand since the app opened: it is the person's to repair.
        fs::write(&path, "{ \"accounts\": [").unwrap();
        assert_eq!(roster.remove(ONE), Err(Fault::NotKept));
        assert_eq!(fs::read_to_string(&path).unwrap(), "{ \"accounts\": [");
    }

    #[test]
    fn the_accounts_take_another_order_only_when_all_of_them_are_named() {
        let directory = TemporaryDirectory::new().unwrap();
        let path = directory.path().join("accounts.json");
        let mut before: Value = serde_json::from_str(EXAMPLE).unwrap();
        // One that is off, and what only the file says of it, go with it.
        before["accounts"][1]["active"] = false.into();
        let text = before.to_string();
        fs::write(&path, &text).unwrap();
        fs::set_permissions(&path, PermissionsExt::from_mode(0o600)).unwrap();
        let roster = Roster::new(Some(path.clone()));
        let arrange = |numbers: &[&str]| {
            let numbers: Vec<_> = numbers.iter().map(|&number| number.to_owned()).collect();
            roster.arrange(&numbers)
        };
        const TWO: &str = "12025550150";
        const THREE: &str = "12025550199";

        for wrong in [
            &[TWO, ONE][..],
            &[TWO, ONE, ONE],
            &[TWO, ONE, "12025550111"],
            &[TWO, ONE, THREE, THREE],
            &[TWO, ONE, THREE, "12025550111"],
            &[],
        ] {
            assert_eq!(arrange(wrong), Err(Fault::NotAllowed), "{wrong:?}");
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }

        arrange(&[THREE, ONE, TWO]).unwrap();
        let after: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let row = |index: usize| before["accounts"][index].clone();
        assert_eq!(after, json!({ "accounts": [row(2), row(0), row(1)] }));
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
