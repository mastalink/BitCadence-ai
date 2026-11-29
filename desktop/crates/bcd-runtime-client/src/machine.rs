use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::{read_local, RuntimeClient, RuntimeError, RuntimeState};

const WORKERS: &str = "/v1/workers";
const LOGS: &str = "/v1/logs?tail=40";
const STOP: &str = "/v1/runtime/stop";
const MAINTENANCE: &str = "/v1/runtime/maintenance";

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Stop,
    EnterMaintenance,
    LeaveMaintenance,
}

#[derive(Clone, Copy)]
pub(crate) enum Route {
    Status,
    Workers,
    Logs,
    Control(Action),
}

impl Route {
    pub(crate) fn request(self) -> (reqwest::Method, &'static str, &'static str) {
        use reqwest::Method;
        let (method, path) = match self {
            Self::Status => (Method::GET, crate::RUNTIME_STATUS),
            Self::Workers => (Method::GET, WORKERS),
            Self::Logs => return (Method::GET, LOGS, "agentd.logs.token"),
            Self::Control(Action::Stop) => (Method::POST, STOP),
            Self::Control(_) => (Method::POST, MAINTENANCE),
        };
        (method, path, "agentd.token")
    }

    pub(crate) fn body(self) -> Option<serde_json::Value> {
        match self {
            Self::Control(Action::EnterMaintenance) => Some(serde_json::json!({"enabled": true})),
            Self::Control(Action::LeaveMaintenance) => Some(serde_json::json!({"enabled": false})),
            _ => None,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessState {
    Stopped,
    Starting,
    Running,
    Backoff,
    Crashlooped,
    Blocked,
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize, Serialize)]
pub struct Worker {
    pub name: String,
    pub role: String,
    pub instance: Option<String>,
    pub mode: String,
    pub state: ProcessState,
    pub pid: Option<u32>,
    pub uptime_s: Option<f64>,
    pub restarts: u32,
    pub last_exit: Option<i32>,
}

#[derive(Deserialize)]
struct LogTail {
    lines: Vec<String>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct LogEntry {
    timestamp: String,
    event: &'static str,
}

/// Only the collector's timestamp and fixed labels cross IPC. Raw output may
/// contain an arbitrary, unlabelled secret, even when common patterns are filtered.
fn project_log(line: &str) -> Option<LogEntry> {
    let mut fields = line.splitn(4, "  ");
    let timestamp = fields.next()?;
    let worker = fields.next()?;
    let stream = fields.next()?;
    let message = fields.next()?;
    if timestamp.len() != 20
        || !timestamp
            .bytes()
            .zip(b"0000-00-00T00:00:00Z")
            .all(|(actual, expected)| {
                if *expected == b'0' {
                    actual.is_ascii_digit()
                } else {
                    actual == *expected
                }
            })
    {
        return None;
    }

    let event = match (worker, stream, message) {
        ("runtime", "runtime", "maintenance on") => "Entered maintenance",
        ("runtime", "runtime", "maintenance off") => "Left maintenance",
        ("runtime", "runtime", "runtime started, state running") => "Runtime started",
        ("runtime", "runtime", "runtime started, state maintenance") => {
            "Runtime started in maintenance"
        }
        ("runtime", "runtime", "runtime started, state quiesced") => {
            "Runtime started with STOP active"
        }
        ("runtime", "runtime", text) if text.starts_with("tick failed (") => "Runtime tick failed",
        ("runtime", "runtime", text) if text.starts_with("could not write the heartbeat:") => {
            "Heartbeat write failed"
        }
        ("runtime", "runtime", text) if text.starts_with("shutdown was incomplete:") => {
            "Runtime shutdown incomplete"
        }
        (_, "stdout", _) => "Standard output [redacted]",
        (_, "stderr", _) => "Standard error [redacted]",
        _ => "Log message [redacted]",
    };
    Some(LogEntry {
        timestamp: timestamp.into(),
        event,
    })
}

impl RuntimeClient {
    pub async fn workers(&self) -> Result<Vec<Worker>, RuntimeError> {
        self.call(Route::Workers).await
    }

    pub async fn logs(&self) -> Result<Vec<LogEntry>, RuntimeError> {
        let LogTail { lines } = self.call(Route::Logs).await?;
        Ok(lines
            .iter()
            .rev()
            .take(40)
            .filter_map(|line| project_log(line))
            .collect())
    }

    pub async fn enforce_available(&self, action: Action) -> Result<(), RuntimeError> {
        let status = self.status().await?;
        let allowed = !status.stop_active
            && match action {
                Action::Stop => matches!(
                    status.state,
                    RuntimeState::Running | RuntimeState::Maintenance
                ),
                Action::EnterMaintenance => {
                    status.state == RuntimeState::Running && !status.maintenance
                }
                Action::LeaveMaintenance => {
                    status.state == RuntimeState::Maintenance && status.maintenance
                }
            };
        allowed.then_some(()).ok_or(RuntimeError::Rejected)
    }

    pub async fn control(&self, action: Action) -> Result<(), RuntimeError> {
        self.enforce_available(action).await?;
        // Both endpoints have a JSON acknowledgement. Its details stay native.
        let _: BTreeMap<String, serde_json::Value> = self.call(Route::Control(action)).await?;
        Ok(())
    }

    pub fn last_terminal_state(&self) -> Option<RuntimeState> {
        #[derive(Deserialize)]
        struct State {
            state: RuntimeState,
        }
        let data = read_local(&self.home.join("runtime").join("heartbeat.json")).ok()?;
        let State { state } = serde_json::from_slice(&data).ok()?;
        matches!(state, RuntimeState::Stopped | RuntimeState::Crashed).then_some(state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowed_routes_bind_method_target_and_credential() {
        assert_eq!(
            Route::Logs.request(),
            (
                reqwest::Method::GET,
                "/v1/logs?tail=40",
                "agentd.logs.token"
            )
        );
        assert_eq!(
            Route::Workers.request(),
            (reqwest::Method::GET, "/v1/workers", "agentd.token")
        );
        assert_eq!(
            Route::Control(Action::Stop).request(),
            (reqwest::Method::POST, "/v1/runtime/stop", "agentd.token")
        );
        assert_eq!(
            Route::Control(Action::LeaveMaintenance).body(),
            Some(serde_json::json!({"enabled": false}))
        );
    }

    #[test]
    fn raw_worker_output_and_unstructured_logs_never_cross_ipc() {
        let raw = "2026-11-29T10:00:00Z  arbitrary-secret  stderr  bearer fake-value at C:\\Users\\example\\secrets";
        assert_eq!(
            serde_json::to_value(project_log(raw)).unwrap(),
            serde_json::json!({
                "timestamp": "2026-11-29T10:00:00Z", "event": "Standard error [redacted]"
            })
        );
        assert_eq!(project_log("an unstructured credential line"), None);
        assert_eq!(
            project_log("2026-11-29T10:00:00Z  runtime  runtime  tick failed (1): fake-value")
                .unwrap()
                .event,
            "Runtime tick failed"
        );
    }
}
