use serde::Deserialize;

use crate::GatewayError;

#[derive(Clone, Deserialize, PartialEq)]
pub struct Credential {
    pub(super) origin: String,
    pub(super) token: String,
}

#[cfg(windows)]
#[allow(unsafe_code)]
pub(super) fn read() -> Result<Credential, GatewayError> {
    use std::{ptr, slice};
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::{CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC},
    };

    let target: Vec<u16> = "BitCadence Desktop Gateway"
        .encode_utf16()
        .chain([0])
        .collect();
    let mut record = ptr::null_mut::<CREDENTIALW>();
    // The target is NUL terminated and a successful call yields one block owned by CredFree.
    if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut record) } == 0 {
        // GetLastError is read immediately on the same thread.
        return Err(if unsafe { GetLastError() } == ERROR_NOT_FOUND {
            GatewayError::NotEnrolled
        } else {
            GatewayError::CredentialUnavailable
        });
    }
    // CredReadW guarantees a valid record and a blob within its allocation on success.
    let credential = unsafe {
        let blob = (*record).CredentialBlob;
        let size = (*record).CredentialBlobSize as usize;
        let result = if blob.is_null() || size == 0 || size > 2560 {
            Err(GatewayError::CredentialUnavailable)
        } else {
            serde_json::from_slice::<Credential>(slice::from_raw_parts(blob, size))
                .map_err(|_| GatewayError::CredentialUnavailable)
                .and_then(|credential| {
                    if credential.token.is_empty() {
                        Err(GatewayError::CredentialUnavailable)
                    } else {
                        Ok(credential)
                    }
                })
        };
        CredFree(record.cast());
        result
    };
    credential
}

#[cfg(not(windows))]
pub(super) fn read() -> Result<Credential, GatewayError> {
    Err(GatewayError::NotEnrolled)
}
