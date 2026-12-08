//! Passwords and refresh tokens live in the Windows Credential Manager, never in the database.

use crate::error::Result;

const SERVICE: &str = "dev.slne.surfmail";

fn entry(account_id: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new(SERVICE, account_id)?)
}

pub fn store(account_id: &str, secret: &str) -> Result<()> {
    entry(account_id)?.set_password(secret)?;
    Ok(())
}

pub fn load(account_id: &str) -> Result<String> {
    Ok(entry(account_id)?.get_password()?)
}

pub fn delete(account_id: &str) -> Result<()> {
    match entry(account_id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.into()),
    }
}
