use serde::{Deserialize, Serialize};

use crate::project::Scrub;
use serde_json::Value;

#[derive(Deserialize, Serialize)]
pub struct Portfolio {
    pub configured: bool,
    pub warning: Option<String>,
    pub projects: Vec<Project>,
    pub flags: Vec<Flag>,
    pub queues: Queues,
}

#[derive(Deserialize, Serialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub health: String,
    pub done_definition: String,
    pub milestones: Vec<Milestone>,
    pub recent_jobs: Vec<JobLink>,
}

#[derive(Deserialize, Serialize)]
pub struct Milestone {
    pub title: String,
    pub status: String,
}

#[derive(Deserialize, Serialize)]
pub struct JobLink {
    pub id: String,
    pub title: String,
}

#[derive(Deserialize, Serialize)]
pub struct Flag {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub job_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub struct Queues {
    pub cpu: CpuQueue,
    pub gpu: GpuQueue,
}

#[derive(Deserialize, Serialize)]
pub struct CpuQueue {
    pub running: Vec<JobLink>,
    pub pending: Vec<JobLink>,
}

#[derive(Deserialize, Serialize)]
pub struct GpuQueue {
    pub available: bool,
    pub running: Option<u64>,
    pub queued: Option<u64>,
}

#[derive(Deserialize, Serialize)]
pub struct Helpers {
    pub helpers: Vec<Helper>,
    pub problems: Vec<HelperProblem>,
}

#[derive(Deserialize, Serialize)]
pub struct Helper {
    pub id: String,
    pub name: String,
    pub role: String,
    pub word: String,
    pub doing: String,
    pub last_heard: String,
}

#[derive(Deserialize, Serialize)]
pub struct HelperProblem {
    pub kind: String,
    pub helper: String,
    pub summary: String,
}

#[derive(Deserialize, Serialize)]
pub struct Schedules {
    pub schedules: Vec<Schedule>,
    pub timezone: String,
    pub problem: String,
}

#[derive(Deserialize, Serialize)]
pub struct Schedule {
    pub id: String,
    pub name: String,
    pub when: String,
    pub next: String,
    pub on: bool,
}

#[derive(Deserialize, Serialize)]
pub struct Calendar {
    pub start: String,
    pub days: u8,
    pub occurrences: Vec<Occurrence>,
    pub truncated: bool,
}

#[derive(Deserialize, Serialize)]
pub struct Occurrence {
    pub id: String,
    pub name: String,
    pub at: String,
    pub timezone: String,
    pub utc_date: String,
}

/// Redact wire strings before projecting only the fields declared above.
pub(crate) fn redact(value: &mut Value, scrub: &Scrub<'_>) {
    match value {
        Value::String(text) => *text = scrub.clean(text),
        Value::Array(items) => items.iter_mut().for_each(|item| redact(item, scrub)),
        Value::Object(fields) => fields.values_mut().for_each(|item| redact(item, scrub)),
        _ => {}
    }
}
