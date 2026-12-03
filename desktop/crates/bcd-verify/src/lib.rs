//! Offline verification of RS-01 audit chains and the audit trail in evidence packs.
mod canonical;
mod json;

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::io::{BufReader, Read, Seek, SeekFrom};

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use json::{Json, Object, Value};

const FORMAT: &str = "bitcadence.audit-chain";
const HASH_FIELDS: [&str; 6] = [
    "actor_id",
    "actor_role",
    "created_at",
    "detail",
    "event",
    "job_id",
];
type InputResult<T> = Result<T, InputError>;

/// The input could not be read as a supported document.
#[derive(Debug)]
pub enum InputError {
    Io(std::io::Error),
    Invalid(String),
}

impl InputError {
    fn invalid(message: impl Into<String>) -> Self {
        Self::Invalid(message.into())
    }
}

impl fmt::Display for InputError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(error) => error.fmt(out),
            Self::Invalid(message) => message.fmt(out),
        }
    }
}

impl std::error::Error for InputError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            Self::Invalid(_) => None,
        }
    }
}

impl From<std::io::Error> for InputError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

/// Machine-readable RS-01 verdict for one chain.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Verdict {
    pub ok: bool,
    pub count: usize,
    pub broken_at: Option<usize>,
    pub reason: Option<Reason>,
    pub signed: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    PrevHashMismatch,
    InvalidTimestamp,
    ContentHashMismatch,
    SignatureMismatch,
    CheckpointSignature,
    CheckpointTruncated,
    CheckpointHeadMismatch,
}

#[derive(Debug, Serialize)]
pub struct ChainReport {
    pub job_id: String,
    pub observed_job_id: Option<String>,
    pub mixed_job_ids: bool,
    #[serde(flatten)]
    pub verdict: Verdict,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub ok: bool,
    pub chains: Vec<ChainReport>,
    /// Position among all audit rows, when the failure belongs to an event.
    pub first_bad_event: Option<usize>,
}

#[derive(Default)]
struct Chain {
    count: usize,
    head: String,
    at_checkpoint: Option<String>,
    observed_job_id: Option<String>,
    mixed_job_ids: bool,
    broken: Option<(usize, Reason)>,
}

impl Chain {
    fn push(&mut self, row: &Object, key: Option<&[u8]>, checkpoint_count: Option<usize>) {
        self.count += 1;
        if let Some(job_id) = row.get("job_id").and_then(Value::as_str) {
            match &self.observed_job_id {
                Some(first) => self.mixed_job_ids |= first != job_id,
                None => self.observed_job_id = Some(job_id.into()),
            }
        }
        if self.broken.is_some() {
            return;
        }
        match verify_row(row, &self.head, key) {
            Ok(hash) => {
                self.head.clear();
                self.head.push_str(hash);
                if checkpoint_count == Some(self.count) {
                    self.at_checkpoint = Some(hash.into());
                }
            }
            Err(reason) => self.broken = Some((self.count, reason)),
        }
    }

    fn report(
        self,
        job_id: String,
        checkpoint: Option<&Object>,
        key: Option<&[u8]>,
    ) -> ChainReport {
        let (broken_at, reason) = match self.broken {
            Some((index, reason)) => (Some(index), Some(reason)),
            None => (
                None,
                checkpoint.and_then(|point| self.checkpoint_error(&job_id, point, key)),
            ),
        };
        ChainReport {
            job_id,
            observed_job_id: self.observed_job_id,
            mixed_job_ids: self.mixed_job_ids,
            verdict: Verdict {
                ok: reason.is_none(),
                count: self.count,
                broken_at,
                reason,
                signed: key.is_some(),
            },
        }
    }

    fn checkpoint_error(&self, job_id: &str, point: &Object, key: Option<&[u8]>) -> Option<Reason> {
        let content = ["count", "head_hash", "job_id"]
            .into_iter()
            .map(|field| (field, point.get(field).unwrap_or(&Value::Null)));
        let mut canonical = String::new();
        canonical::write_object(&mut canonical, content);
        let valid = key.is_some_and(|key| check_hmac(key, &canonical, point.get("signature")));
        if !valid {
            return Some(Reason::CheckpointSignature);
        }
        let Some(count) = point.get("count").and_then(Value::as_usize) else {
            return Some(Reason::CheckpointTruncated);
        };
        if point.get("job_id").and_then(Value::as_str) != Some(job_id) || count > self.count {
            return Some(Reason::CheckpointTruncated);
        }
        let stored_head = point.get("head_hash").and_then(Value::as_str);
        let head = if count == self.count {
            Some(self.head.as_str())
        } else {
            self.at_checkpoint.as_deref()
        };
        if count > 0 && (head.is_none() || head != stored_head) {
            return Some(Reason::CheckpointHeadMismatch);
        }
        None
    }
}

fn check_hmac(key: &[u8], content: &str, signature: Option<&Value>) -> bool {
    let Some(signature) = signature.and_then(Value::as_str) else {
        return false;
    };
    let mut bytes = [0; 32];
    if signature.bytes().any(|byte| byte.is_ascii_uppercase())
        || hex::decode_to_slice(signature, &mut bytes).is_err()
    {
        return false;
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts every key size");
    mac.update(content.as_bytes());
    mac.verify_slice(&bytes).is_ok()
}

fn verify_row<'a>(row: &'a Object, previous: &str, key: Option<&[u8]>) -> Result<&'a str, Reason> {
    let stored_prev = row.get("prev_hash").unwrap_or(&Value::Null);
    if stored_prev
        .as_str()
        .or_else(|| matches!(stored_prev, Value::Null).then_some(""))
        != Some(previous)
    {
        return Err(Reason::PrevHashMismatch);
    }
    let (timestamp, legacy) = row
        .get("created_at")
        .and_then(Value::as_str)
        .and_then(canonical::timestamp)
        .ok_or(Reason::InvalidTimestamp)?;
    let stored_hash = row
        .get("hash")
        .and_then(Value::as_str)
        .ok_or(Reason::ContentHashMismatch)?;
    let matches = |timestamp| {
        let timestamp = Value::String(timestamp);
        let fields = HASH_FIELDS.into_iter().map(|field| {
            let value = if field == "created_at" {
                &timestamp
            } else {
                row.get(field).unwrap_or(&Value::Null)
            };
            (field, value)
        });
        let mut material = String::from(previous);
        material.push('\n');
        canonical::write_object(&mut material, fields);
        stored_hash == hex::encode(Sha256::digest(material))
    };
    if !(matches(timestamp) || legacy.is_some_and(matches)) {
        return Err(Reason::ContentHashMismatch);
    }
    if key.is_some_and(|key| !check_hmac(key, stored_hash, row.get("signature"))) {
        return Err(Reason::SignatureMismatch);
    }
    Ok(stored_hash)
}

#[derive(Default)]
struct Evidence {
    chains: HashMap<String, Chain>,
    rows: usize,
    first_bad_event: Option<usize>,
}

impl Evidence {
    fn push(&mut self, row: &Object, key: Option<&[u8]>) -> InputResult<()> {
        self.rows += 1;
        let id = row
            .get("job_id")
            .and_then(Value::as_str)
            .ok_or_else(|| InputError::invalid("evidence row requires a string job_id"))?;
        let chain = self.chains.entry(id.into()).or_default();
        chain.push(row, key, None);
        if chain.broken.is_some() && self.first_bad_event.is_none() {
            self.first_bad_event = Some(self.rows);
        }
        Ok(())
    }

    fn report(self, key: Option<&[u8]>) -> Report {
        let ordered: BTreeMap<_, _> = self.chains.into_iter().collect();
        Report {
            ok: self.first_bad_event.is_none(),
            first_bad_event: self.first_bad_event,
            chains: ordered
                .into_iter()
                .map(|(id, chain)| chain.report(id, None, key))
                .collect(),
        }
    }
}

enum Document {
    Export {
        job_id: String,
        chain: Chain,
        checkpoint: Option<Object>,
    },
    Evidence(Evidence),
}

fn scan<R: Read>(
    reader: R,
    key: Option<&[u8]>,
    checkpoint_count: Option<usize>,
    embedded_trail: bool,
) -> InputResult<Document> {
    let mut json = Json::new(BufReader::new(reader));
    let (mut format, mut version, mut job_id, mut chain, mut checkpoint) =
        (None, None, None, None, None);
    let mut evidence = None;
    let mut envelope = None;
    json.object(|json, field| {
        match field.as_str() {
            "format" if !embedded_trail => format = Some(json.string()?),
            "version" if !embedded_trail => version = Some(json.value(0)?),
            "job_id" if !embedded_trail => job_id = Some(json.string()?),
            "events" if !embedded_trail => {
                let mut events = Chain::default();
                json.array(|json| {
                    events.push(&json.row()?, key, checkpoint_count);
                    Ok(())
                })?;
                chain = Some(events);
            }
            "checkpoint" if !embedded_trail => checkpoint = Some(json.row()?),
            "audit_events" => {
                let mut events = Evidence::default();
                json.array(|json| events.push(&json.row()?, key))?;
                evidence = Some(events);
            }
            "files" if !embedded_trail => {
                let mut trail = None;
                json.array(|json| {
                    let entry = json.row()?;
                    if entry.get("filename").and_then(Value::as_str) == Some("audit-trail.json") {
                        if trail.is_some() {
                            return Err(InputError::invalid("duplicate audit-trail.json member"));
                        }
                        let text = entry.get("text").and_then(Value::as_str).ok_or_else(|| {
                            InputError::invalid("audit-trail.json member requires text")
                        })?;
                        if let Document::Evidence(events) = scan(text.as_bytes(), key, None, true)?
                        {
                            trail = Some(events);
                        }
                    }
                    Ok(())
                })?;
                envelope = Some(
                    trail.ok_or_else(|| InputError::invalid("missing audit-trail.json member"))?,
                );
            }
            _ => json.skip(0)?,
        }
        Ok(())
    })?;
    json.end()?;
    match (
        format, version, job_id, chain, checkpoint, evidence, envelope,
    ) {
        (Some(format), Some(version), Some(job_id), Some(chain), checkpoint, None, None)
            if format == FORMAT && version.as_usize() == Some(1) =>
        {
            Ok(Document::Export {
                job_id,
                chain,
                checkpoint,
            })
        }
        (None, None, None, None, None, Some(evidence), None)
        | (None, None, None, None, None, None, Some(evidence)) => Ok(Document::Evidence(evidence)),
        _ => Err(InputError::invalid(
            "expected RS-01 version 1 or an evidence audit trail",
        )),
    }
}

/// Verify a single export, a raw evidence audit trail, or the gateway's evidence envelope.
/// The reader must start at the document. A historical checkpoint can require a second
/// pass to obtain its head without retaining every hash. An empty key is treated as absent.
pub fn verify<R: Read + Seek>(mut reader: R, key: Option<&[u8]>) -> InputResult<Report> {
    let start = reader.stream_position()?;
    let key = key.filter(|key| !key.is_empty());
    let document = scan(&mut reader, key, None, false)?;
    let (job_id, chain, checkpoint) = match document {
        Document::Evidence(evidence) => return Ok(evidence.report(key)),
        Document::Export {
            job_id,
            chain,
            checkpoint,
        } => (job_id, chain, checkpoint),
    };
    let count = checkpoint
        .as_ref()
        .and_then(|point| point.get("count"))
        .and_then(Value::as_usize);
    let historical = count.filter(|&count| count > 0 && count < chain.count);
    let (job_id, chain, checkpoint) =
        if key.is_some() && chain.broken.is_none() && historical.is_some() {
            reader.seek(SeekFrom::Start(start))?;
            match scan(reader, key, historical, false)? {
                Document::Export {
                    job_id: second_id,
                    chain,
                    checkpoint: second_point,
                } if second_id == job_id && second_point == checkpoint => {
                    (second_id, chain, second_point)
                }
                _ => return Err(InputError::invalid("document changed during verification")),
            }
        } else {
            (job_id, chain, checkpoint)
        };
    let report = chain.report(job_id, checkpoint.as_ref(), key);
    Ok(Report {
        ok: report.verdict.ok,
        first_bad_event: report.verdict.broken_at,
        chains: vec![report],
    })
}
