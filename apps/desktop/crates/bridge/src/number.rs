//! The number of an account, as WhatsApp writes it.

/// The number of a linked account's own PN JID. A LID is never read as a number.
pub(crate) fn account_number(jid: &str) -> Option<&str> {
    let user = jid.strip_suffix("@s.whatsapp.net")?;
    let (number, device) = user.split_once(':').unwrap_or((user, "0"));
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    (digits(number) && digits(device)).then_some(number)
}

#[cfg(test)]
mod tests {
    use super::account_number;

    #[test]
    fn reads_only_a_phone_number_jid() {
        assert_eq!(
            account_number("12025550100:3@s.whatsapp.net"),
            Some("12025550100")
        );
        assert_eq!(
            account_number("12025550100@s.whatsapp.net"),
            Some("12025550100")
        );
        assert_eq!(account_number("12025550100@lid"), None);
        assert_eq!(account_number("12025550100"), None);
        assert_eq!(account_number("12025550100:x@s.whatsapp.net"), None);
    }
}
