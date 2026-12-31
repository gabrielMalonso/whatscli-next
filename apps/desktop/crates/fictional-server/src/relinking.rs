//! An account that the phone took out, and its QR to link it again.

use serde_json::{Value, json};

use crate::World;

/// A PNG that says "conta inventada, de um teste", and links nothing.
const PNG: &str = include_str!("relinking.png.txt");

/// What the phone did with the QR, once somebody asked for it.
#[derive(Clone, Copy, PartialEq)]
enum Phone {
    /// Nobody asked. `true` once another number read the last one.
    Away(bool),
    Looks,
    Unreached,
    Read,
}

/// `None` while the account is linked.
#[derive(Default)]
pub(crate) struct Out(Option<Phone>);

impl World {
    /// `out`, `unreached`, `back`, `read`, `other` or `linked`, as the phone does it.
    pub fn phone_does(&mut self, what: &str) -> bool {
        let phone = match what {
            "out" => Some(Phone::Away(false)),
            "unreached" => Some(Phone::Unreached),
            "back" => Some(Phone::Looks),
            "read" => Some(Phone::Read),
            "other" => Some(Phone::Away(true)),
            "linked" => None,
            _ => return false,
        };
        self.set_phone(phone);
        self.set_online(phone.is_none());
        true
    }

    fn set_phone(&mut self, phone: Option<Phone>) {
        self.out.0 = phone;
        self.log("relink", json!({}));
    }

    /// What `status` says of it.
    pub(crate) fn relink(&self) -> Value {
        match self.out.0 {
            None => Value::Null,
            Some(Phone::Away(other)) => {
                json!({ "state": "available", "ended": other.then_some("other-number") })
            }
            Some(Phone::Looks) => json!({ "state": "waiting" }),
            Some(Phone::Unreached) => json!({ "state": "offline" }),
            Some(Phone::Read) => json!({ "state": "linking" }),
        }
    }

    pub(crate) fn has_qr(&self) -> bool {
        self.out.0 == Some(Phone::Looks)
    }

    pub(crate) fn recovery(&self) -> Value {
        let (state, reason) = if self.out.0.is_some() {
            ("intervention-required", Some("logged-out"))
        } else {
            ("open", None)
        };
        json!({
            "state": state, "reason": reason, "code": null, "attempt": 0,
            "nextRetryAt": null, "since": self.journal[0]["at"],
        })
    }

    /// Somebody asks for a QR, or gives it up.
    pub(crate) fn ask_again(&mut self, request: &Value) {
        let phone = self.out.0;
        if request["phone"] == self.number.as_str()
            && phone.is_some_and(|phone| phone != Phone::Read)
        {
            self.set_phone(Some(if request["cancel"] == true {
                Phone::Away(false)
            } else {
                Phone::Looks
            }));
        }
    }

    /// Why it was refused, or the data.
    pub(crate) fn linking(&self, request: &Value) -> Result<Value, &'static str> {
        match request["command"].as_str() {
            Some("pair-qr") if self.has_qr() => Ok(json!({ "png": PNG.trim() })),
            Some("pair-code") if self.has_qr() => Ok(json!({ "code": "AB3K9XQ2" })),
            Some("relink") if request["phone"] != self.number.as_str() => Err("ACCOUNT_MISMATCH"),
            Some("relink") if self.out.0.is_some() => Ok(json!({ "relink": self.relink() })),
            _ => Err("PRECONDITION_FAILED"),
        }
    }
}
