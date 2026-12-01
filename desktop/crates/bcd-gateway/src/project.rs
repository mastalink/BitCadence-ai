//! Gateway rows -> the fixed shapes the renderer receives. Unlisted fields never leave this crate, and
//! gateway tokens are removed from every string. The web build applies the same projection
//! (`ui/src/transport/wire.ts`); `tests/fixtures/projection.json` holds both to one result.

use serde::Serialize;
use serde_json::Value;

const MAX_TEXT: usize = 8_000;
const TOKEN_PREFIX: &str = "mco_tok_";
const REDACTED: &str = "[redacted]";
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

#[derive(Debug, Serialize)]
pub struct Job {
    pub id: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub target_agent_role: String,
    pub target_agent_id: String,
    pub source_agent_id: String,
    pub leased_by_instance_id: String,
    pub priority: i64,
    pub created_at: String,
    pub updated_at: String,
    pub started_at: String,
    pub completed_at: String,
    pub approved_by: String,
    pub error_message: String,
    pub progress: String,
    pub progress_at: String,
    pub result: String,
    pub score_run: String,
    pub score_id: String,
    pub attempt: i64,
    pub workflow: String,
}

#[derive(Debug, Serialize)]
pub struct Event {
    pub id: String,
    pub job_id: String,
    pub event: String,
    pub actor_id: String,
    pub actor_role: String,
    pub created_at: String,
    pub job_title: String,
    pub job_status: String,
}

#[derive(Debug, Serialize)]
pub struct Approvals {
    pub jobs: Vec<Job>,
    pub truncated: bool,
}

/// Cleans strings on their way to the renderer. `secret` is the credential the bridge itself holds.
pub(crate) struct Scrub<'a> {
    pub secret: &'a str,
}

impl Scrub<'_> {
    pub(crate) fn clean(&self, value: &str) -> String {
        // The held credential first, whatever its shape; then anything that looks like a gateway token.
        let value = if self.secret.is_empty() {
            value.to_owned()
        } else {
            value.replace(self.secret, REDACTED)
        };
        let mut rest = value.as_str();
        let mut clean = String::with_capacity(rest.len());
        while let Some(start) = rest.find(TOKEN_PREFIX) {
            clean.push_str(&rest[..start]);
            clean.push_str(REDACTED);
            let tail = &rest[start + TOKEN_PREFIX.len()..];
            let end = tail
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
                .unwrap_or(tail.len());
            rest = &tail[end..];
        }
        clean.push_str(rest);
        // Truncate after redaction, so a cut can never leave part of a token behind.
        if let Some((end, _)) = clean.char_indices().nth(MAX_TEXT) {
            clean.truncate(end);
        }
        clean
    }

    /// The first non-empty string among `values`.
    fn text(&self, values: &[&Value]) -> String {
        values
            .iter()
            .filter_map(|value| value.as_str())
            .find(|value| !value.is_empty())
            .map(|value| self.clean(value))
            .unwrap_or_default()
    }

    pub(crate) fn job(&self, row: &Value) -> Job {
        let field = |name: &str| self.text(&[&row[name]]);
        let input = &row["input_payload"];
        let output = &row["output_payload"];
        let score = &input["score"];
        let flow = &input["workflow"];
        let progress = &output["progress"];
        let sentence = output["progress"]
            .as_str()
            .or_else(|| progress["message"].as_str())
            .filter(|sentence| !sensitive(sentence) && !self.holds_secret(sentence));
        Job {
            id: field("id"),
            title: field("title"),
            description: self.text(&[&row["description"], &input["prompt"]]),
            status: field("status"),
            target_agent_role: field("target_agent_role"),
            target_agent_id: field("target_agent_id"),
            source_agent_id: field("source_agent_id"),
            leased_by_instance_id: field("leased_by_instance_id"),
            priority: whole(&row["priority"], 0),
            created_at: field("created_at"),
            updated_at: field("updated_at"),
            started_at: field("started_at"),
            completed_at: field("completed_at"),
            approved_by: field("approved_by"),
            error_message: field("error_message"),
            progress: sentence
                .map(|sentence| self.clean(sentence))
                .unwrap_or_default(),
            progress_at: self.text(&[&progress["at"], &row["progress_at"]]),
            result: self.text(&[&output["result"], &output["output"]]),
            score_run: self.text(&[&score["run_id"]]),
            score_id: self.text(&[&score["score_id"]]),
            attempt: whole(&score["attempt"], 1),
            workflow: self.text(&[&row["workflow"], &flow["name"], &flow["run"]]),
        }
    }

    pub(crate) fn event(&self, row: &Value) -> Event {
        let field = |name: &str| self.text(&[&row[name]]);
        Event {
            id: match &row["id"] {
                Value::Number(number) => number.to_string(),
                other => self.text(&[other]),
            },
            job_id: field("job_id"),
            event: field("event"),
            actor_id: field("actor_id"),
            actor_role: field("actor_role"),
            created_at: field("created_at"),
            job_title: field("job_title"),
            job_status: field("job_status"),
        }
    }

    fn holds_secret(&self, value: &str) -> bool {
        !self.secret.is_empty() && value.contains(self.secret)
    }
}

fn whole(value: &Value, fallback: i64) -> i64 {
    value
        .as_f64()
        .filter(|number| number.fract() == 0.0 && number.abs() <= MAX_SAFE_INTEGER)
        .map_or(fallback, |number| number as i64)
}

/// A progress line is a sentence: never a serialization or a credential dump.
fn sensitive(value: &str) -> bool {
    if value.contains(['{', '}', '[', ']', '\n']) {
        return true;
    }
    let lower = value.to_ascii_lowercase();
    if lower.contains(TOKEN_PREFIX) || lower.contains("bearer ") {
        return true;
    }
    ["token", "password", "secret"].iter().any(|word| {
        lower.match_indices(word).any(|(start, _)| {
            lower[start + word.len()..]
                .trim_start()
                .starts_with([':', '='])
        })
    })
}
