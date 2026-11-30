//! The desktop as the owner's confirmation issuer: one Ed25519 key in the user's credential store.
//!
//! A grant is signed only after the caller has shown a native confirmation. This module never claims platform
//! user verification, so the runtime refuses dangerous actions signed here.

use std::{
    collections::BTreeMap,
    io::Read,
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use ed25519_dalek::{Signer, SigningKey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    plugins::{is_fingerprint, is_name, ActionSpec, ParameterType, TrustOperation},
    RuntimeError,
};

const OWNER_FILE: &str = "plugin-owner.toml";
const SUGGESTED_INSTANCE: &str = "desktop-owner";
/// The runtime accepts at most 60 seconds.
const LIFETIME_SECONDS: u64 = 30;
/// Longest text parameter the desktop will confirm: the owner must be able to read all of it.
const MAX_TEXT: usize = 256;
/// Larger integers lose precision on their way through the webview.
const MAX_INTEGER: i64 = (1 << 53) - 1;

#[derive(Debug, Serialize)]
pub struct SignedGrant {
    claims: Value,
    signature: String,
}

pub struct OwnerKey(SigningKey);

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct OwnerSetup {
    /// True when the runtime's owner file names this desktop's key.
    pub ready: bool,
    pub instance: String,
    pub public_key: String,
}

#[derive(Deserialize)]
struct OwnerFile {
    instance: String,
    public_key: String,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn nonce() -> Result<String, RuntimeError> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| RuntimeError::CredentialUnavailable)?;
    Ok(hex(&bytes))
}

/// Python's `json.dumps(sort_keys=True, separators=(",", ":"))`, which is the form the runtime verifies.
/// Values here are strings, booleans, integers, whole-second floats and objects.
fn canonical(value: &Value, out: &mut String) {
    match value {
        Value::String(text) => {
            out.push('"');
            for unit in text.chars() {
                match unit {
                    '"' => out.push_str("\\\""),
                    '\\' => out.push_str("\\\\"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    '\u{8}' => out.push_str("\\b"),
                    '\u{c}' => out.push_str("\\f"),
                    ' '..='~' => out.push(unit),
                    _ => {
                        let mut buffer = [0u16; 2];
                        for code in unit.encode_utf16(&mut buffer) {
                            out.push_str(&format!("\\u{code:04x}"));
                        }
                    }
                }
            }
            out.push('"');
        }
        Value::Object(map) => {
            let sorted: BTreeMap<_, _> = map.iter().collect();
            out.push('{');
            for (index, (key, item)) in sorted.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                canonical(&Value::String(key.clone()), out);
                out.push(':');
                canonical(item, out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                canonical(item, out);
            }
            out.push(']');
        }
        other => out.push_str(&other.to_string()),
    }
}

/// Parameters must be exactly the declared ones, with the declared types, and short enough to read.
pub fn check_parameters(
    spec: &ActionSpec,
    parameters: &BTreeMap<String, Value>,
) -> Result<(), RuntimeError> {
    if parameters.len() != spec.parameters.len() {
        return Err(RuntimeError::Rejected);
    }
    for parameter in &spec.parameters {
        let value = parameters
            .get(&parameter.name)
            .ok_or(RuntimeError::Rejected)?;
        let valid = match parameter.kind {
            ParameterType::String => value.as_str().is_some_and(|text| {
                text.chars().count() <= MAX_TEXT
                    && !text.contains(['\0', '\r', '\n'])
                    && (parameter.choices.is_empty()
                        || parameter.choices.iter().any(|choice| choice == text))
            }),
            ParameterType::Integer => value
                .as_i64()
                .is_some_and(|number| (-MAX_INTEGER..=MAX_INTEGER).contains(&number)),
            ParameterType::Boolean => value.is_boolean(),
        };
        if !valid || !is_name(&parameter.name) {
            return Err(RuntimeError::Rejected);
        }
    }
    Ok(())
}

impl OwnerKey {
    pub fn from_seed(seed: [u8; 32]) -> Self {
        Self(SigningKey::from_bytes(&seed))
    }

    /// Reads this user's owner key, creating it on first use.
    pub fn load_or_create() -> Result<Self, RuntimeError> {
        // Two first uses at once must not create two keys.
        static CREATING: Mutex<()> = Mutex::new(());
        let _guard = CREATING
            .lock()
            .map_err(|_| RuntimeError::CredentialUnavailable)?;
        if let Some(seed) = store::read()? {
            return Ok(Self::from_seed(seed));
        }
        let mut seed = [0u8; 32];
        getrandom::fill(&mut seed).map_err(|_| RuntimeError::CredentialUnavailable)?;
        store::write(&seed)?;
        Ok(Self::from_seed(seed))
    }

    pub fn public_key(&self) -> String {
        hex(self.0.verifying_key().as_bytes())
    }

    /// Compares this key with the runtime's owner file. Only the owner edits that file.
    pub fn setup(&self, home: &Path) -> OwnerSetup {
        let public_key = self.public_key();
        let mut text = String::new();
        let configured = std::fs::File::open(home.join(OWNER_FILE))
            .ok()
            .and_then(|file| file.take(4096).read_to_string(&mut text).ok())
            .and_then(|_| toml::from_str::<OwnerFile>(&text).ok())
            .filter(|owner| is_name(&owner.instance));
        match configured {
            Some(owner) => OwnerSetup {
                ready: owner.public_key == public_key,
                instance: owner.instance,
                public_key,
            },
            None => OwnerSetup {
                ready: false,
                instance: SUGGESTED_INSTANCE.into(),
                public_key,
            },
        }
    }

    pub fn trust_grant(
        &self,
        owner: &str,
        audience: &str,
        plugin: &str,
        operation: TrustOperation,
        trust: &str,
    ) -> Result<SignedGrant, RuntimeError> {
        self.grant(
            "bitcadence.owner-trust/1",
            owner,
            audience,
            plugin,
            trust,
            [("operation", json!(operation.name()))],
        )
    }

    pub fn action_grant(
        &self,
        owner: &str,
        audience: &str,
        plugin: &str,
        action: &str,
        parameters: &BTreeMap<String, Value>,
        trust: &str,
    ) -> Result<SignedGrant, RuntimeError> {
        if !is_name(action) {
            return Err(RuntimeError::Rejected);
        }
        self.grant(
            "bitcadence.owner-grant/1",
            owner,
            audience,
            plugin,
            trust,
            [("action", json!(action)), ("parameters", json!(parameters))],
        )
    }

    fn grant<const N: usize>(
        &self,
        domain: &str,
        owner: &str,
        audience: &str,
        plugin: &str,
        trust: &str,
        specific: [(&str, Value); N],
    ) -> Result<SignedGrant, RuntimeError> {
        if !is_name(owner) || !is_name(plugin) || !is_fingerprint(trust) {
            return Err(RuntimeError::Rejected);
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| RuntimeError::Rejected)?
            .as_secs();
        let mut claims = json!({
            "nonce": nonce()?,
            "owner": owner,
            "plugin": plugin,
            "trust": trust,
            "audience": audience,
            // The runtime's contract types these as floats and signs them as such.
            "issued_at": now as f64,
            "expires_at": (now + LIFETIME_SECONDS) as f64,
            "verification": "confirmed",
        });
        for (key, value) in specific {
            claims[key] = value;
        }
        Ok(self.sign(domain, claims))
    }

    fn sign(&self, domain: &str, claims: Value) -> SignedGrant {
        let mut message = format!("{domain}\n");
        canonical(&claims, &mut message);
        let signature = hex(&self.0.sign(message.as_bytes()).to_bytes());
        SignedGrant { claims, signature }
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod store {
    use std::{ptr, slice};

    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::{
            CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
            CRED_TYPE_GENERIC,
        },
    };

    use crate::RuntimeError;

    fn target() -> Vec<u16> {
        "BitCadence Desktop Plugin Owner"
            .encode_utf16()
            .chain([0])
            .collect()
    }

    pub(super) fn read() -> Result<Option<[u8; 32]>, RuntimeError> {
        let target = target();
        let mut record = ptr::null_mut::<CREDENTIALW>();
        // The target is NUL terminated and a successful call yields one block owned by CredFree.
        if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut record) } == 0 {
            // GetLastError is read immediately on the same thread.
            return if unsafe { GetLastError() } == ERROR_NOT_FOUND {
                Ok(None)
            } else {
                Err(RuntimeError::CredentialUnavailable)
            };
        }
        // CredReadW guarantees a valid record and a blob within its allocation on success.
        let seed = unsafe {
            let blob = (*record).CredentialBlob;
            let seed = if blob.is_null() || (*record).CredentialBlobSize != 32 {
                None
            } else {
                <[u8; 32]>::try_from(slice::from_raw_parts(blob, 32)).ok()
            };
            CredFree(record.cast());
            seed
        };
        // A damaged record is reported, never silently replaced.
        seed.map(Some).ok_or(RuntimeError::CredentialUnavailable)
    }

    pub(super) fn write(seed: &[u8; 32]) -> Result<(), RuntimeError> {
        let mut target = target();
        let mut blob = *seed;
        // Zero is a valid value for every optional member.
        let mut record: CREDENTIALW = unsafe { std::mem::zeroed() };
        record.Type = CRED_TYPE_GENERIC;
        record.TargetName = target.as_mut_ptr();
        record.CredentialBlob = blob.as_mut_ptr();
        record.CredentialBlobSize = 32;
        record.Persist = CRED_PERSIST_LOCAL_MACHINE;
        // Every pointer refers to a local buffer that outlives the call.
        if unsafe { CredWriteW(&record, 0) } == 0 {
            return Err(RuntimeError::CredentialUnavailable);
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod store {
    use crate::RuntimeError;

    pub(super) fn read() -> Result<Option<[u8; 32]>, RuntimeError> {
        Err(RuntimeError::CredentialUnavailable)
    }

    pub(super) fn write(_: &[u8; 32]) -> Result<(), RuntimeError> {
        Err(RuntimeError::CredentialUnavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::Parameter;

    fn spec(parameters: &[(&str, ParameterType, &[&str])]) -> ActionSpec {
        ActionSpec {
            dangerous: false,
            parameters: parameters
                .iter()
                .map(|(name, kind, choices)| Parameter {
                    name: (*name).into(),
                    kind: *kind,
                    choices: choices.iter().map(|choice| (*choice).into()).collect(),
                })
                .collect(),
        }
    }

    #[test]
    fn signs_the_same_message_as_the_runtime() {
        // Independent fixture from mco.runtime.plugins.grants.grant_message with a key of 32 bytes of 0x07.
        let key = OwnerKey::from_seed([7; 32]);
        let claims = json!({
            "nonce": "012345678901234567890123456789ab", "owner": "example-owner",
            "plugin": "example-hello", "action": "greet",
            "parameters": {"name": "A \"quoted\" \\ é 😀 \u{7f}\t", "count": -3, "loud": true},
            "trust": "a".repeat(64), "audience": "b".repeat(32),
            "issued_at": 1_700_000_000_f64, "expires_at": 1_700_000_030_f64,
            "verification": "confirmed",
        });
        let signed = key.sign("bitcadence.owner-grant/1", claims);
        assert_eq!(
            key.public_key(),
            "ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c"
        );
        assert_eq!(signed.signature, "5d5587ce0810b8d4db19356eb8284e8e49a43023a3b5399ccec01035a7586cfc23d07ed7e2fc8d186241f229e1c24a28d369498741bbad22e05bde4844d0dd08");
    }

    #[test]
    fn grants_are_fresh_short_lived_and_never_claim_platform_verification() {
        let key = OwnerKey::from_seed([7; 32]);
        let issue = || {
            key.trust_grant(
                "example-owner",
                "audience",
                "example-hello",
                TrustOperation::Approve,
                &"a".repeat(64),
            )
            .unwrap()
        };
        let (first, second) = (issue(), issue());
        assert_ne!(first.claims["nonce"], second.claims["nonce"]);
        assert_eq!(first.claims["verification"], "confirmed");
        assert_eq!(first.claims["operation"], "approve");
        let life = first.claims["expires_at"].as_f64().unwrap()
            - first.claims["issued_at"].as_f64().unwrap();
        assert_eq!(life, 30.0);
        assert!(key
            .trust_grant(
                "example-owner",
                "a",
                "../x",
                TrustOperation::Enable,
                &"a".repeat(64)
            )
            .is_err());
        assert!(key
            .trust_grant("example-owner", "a", "x", TrustOperation::Enable, "short")
            .is_err());
    }

    #[test]
    fn parameters_must_match_the_declaration_exactly() {
        let spec = spec(&[
            ("name", ParameterType::String, &[]),
            ("mode", ParameterType::String, &["soft"]),
            ("count", ParameterType::Integer, &[]),
            ("loud", ParameterType::Boolean, &[]),
        ]);
        let good = BTreeMap::from([
            ("name".to_owned(), json!("Example")),
            ("mode".to_owned(), json!("soft")),
            ("count".to_owned(), json!(3)),
            ("loud".to_owned(), json!(false)),
        ]);
        assert_eq!(check_parameters(&spec, &good), Ok(()));
        for (name, bad) in [
            ("name", json!("two\nlines")),
            ("name", json!("x".repeat(MAX_TEXT + 1))),
            ("name", json!(1)),
            ("mode", json!("hard")),
            ("count", json!(1.5)),
            ("count", json!(1_u64 << 60)),
            ("loud", json!("true")),
        ] {
            let mut parameters = good.clone();
            parameters.insert(name.into(), bad.clone());
            assert!(
                check_parameters(&spec, &parameters).is_err(),
                "{name} {bad}"
            );
        }
        let mut extra = good.clone();
        extra.insert("extra".into(), json!(true));
        assert!(check_parameters(&spec, &extra).is_err());
        assert!(check_parameters(&spec, &BTreeMap::new()).is_err());
    }

    #[test]
    fn setup_is_ready_only_for_this_key() {
        let key = OwnerKey::from_seed([7; 32]);
        let home = tempfile::tempdir().unwrap();
        assert!(!key.setup(home.path()).ready);
        let write = |public_key: &str| {
            std::fs::write(
                home.path().join(OWNER_FILE),
                format!("instance = \"example-owner\"\npublic_key = \"{public_key}\"\n"),
            )
            .unwrap();
        };
        write(&"0".repeat(64));
        assert!(!key.setup(home.path()).ready);
        write(&key.public_key());
        let setup = key.setup(home.path());
        assert!(setup.ready);
        assert_eq!(setup.instance, "example-owner");
    }
}
