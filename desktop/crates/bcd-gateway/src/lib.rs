//! Native gateway transport. The UI receives fixed types, never wire frames or headers.
#![deny(unsafe_code)]

mod credentials;
mod job_actions;
#[cfg(test)]
mod parser_fuzz;
mod project;
#[cfg(test)]
mod tests;
pub mod workspace;

use std::time::Duration;

use credentials::Credential;
use futures_util::{SinkExt, StreamExt};
use project::Scrub;
use reqwest::{redirect::Policy, Url};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};

pub use job_actions::{JobAction, JobActionReceipt};
pub use project::{Approvals, Event, Job};

const JOBS: &str = "/api/jobs";
const AGENTS: &str = "/api/agents";
const APPROVALS: &str = "/api/jobs/approval-view";
const EVENTS: &str = "/api/events";
const PORTFOLIO: &str = "/api/portfolio";
const HELPERS: &str = "/api/helpers";
const SCHEDULES: &str = "/api/schedules";
const SCHEDULE_CALENDAR: &str = "/api/schedules/calendar";
const JOB_LIMIT: &str = "500";
const EVENT_LIMIT: &str = "200";
const BROADCAST: &str = "/ws/broadcast";
const IO_TIMEOUT: Duration = Duration::from_secs(8);
const EVENT_WAIT: Duration = Duration::from_secs(3);
/// One push frame.
const MAX_FRAME: usize = 1024 * 1024;
/// One list read: a full job window with its prompts.
const MAX_DOCUMENT: usize = 16 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GatewayError {
    NotEnrolled,
    CredentialUnavailable,
    Denied,
    Unavailable,
    Rejected,
    InvalidResponse,
    NotFound,
    OperatorRequired,
    JobChanged,
    ActionCancelled,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GatewayEvent {
    Activity,
    Idle,
}

/// The desktop gateway surface is limited to fixed reads and one push channel.
fn allowed(method: &str, raw_path: &str) -> bool {
    match method {
        "GET" => {
            matches!(
                raw_path,
                JOBS | AGENTS
                    | APPROVALS
                    | EVENTS
                    | PORTFOLIO
                    | HELPERS
                    | SCHEDULES
                    | SCHEDULE_CALENDAR
            ) || is_job_events(raw_path)
                || raw_path.strip_prefix("/api/jobs/").is_some_and(is_uuid)
        }
        "POST" => raw_path == JOBS || job_actions::is_action_path(raw_path),
        "WS" => raw_path == BROADCAST,
        _ => false,
    }
}

/// Exactly `/api/jobs/<lowercase uuid>/events`.
fn is_job_events(raw_path: &str) -> bool {
    raw_path
        .strip_prefix("/api/jobs/")
        .and_then(|rest| rest.strip_suffix("/events"))
        .is_some_and(is_uuid)
}

fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                matches!(byte, b'0'..=b'9' | b'a'..=b'f')
            }
        })
}

fn endpoint(origin: &str, method: &str, raw_path: &str) -> Result<Url, GatewayError> {
    // Compare the raw path before URL parsing could normalize dot segments or slashes.
    if !allowed(method, raw_path) {
        return Err(GatewayError::Denied);
    }
    let mut url = Url::parse(origin).map_err(|_| GatewayError::CredentialUnavailable)?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
    {
        return Err(GatewayError::CredentialUnavailable);
    }
    url.set_path(raw_path);
    if method == "WS" {
        let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
        url.set_scheme(scheme).map_err(|_| GatewayError::Denied)?;
    }
    Ok(url)
}

pub struct Gateway {
    http: reqwest::Client,
}

#[derive(Deserialize)]
pub struct AgentPresence {
    pub instance_id: String,
    pub effective_status: Presence,
    #[serde(default)]
    pub state: WorkerBoardState,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerBoardState {
    Working,
    Standby,
    OutOfQuota,
    Broken,
    Offline,
    #[default]
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Presence {
    Online,
    Offline,
    Disabled,
    #[serde(other)]
    Unknown,
}

impl Gateway {
    pub fn new() -> Result<Self, GatewayError> {
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .timeout(IO_TIMEOUT)
            .build()
            .map_err(|_| GatewayError::Unavailable)?;
        Ok(Self { http })
    }

    pub async fn jobs(&self) -> Result<Vec<Job>, GatewayError> {
        let credential = credentials::read()?;
        self.jobs_with(&credential).await
    }

    pub async fn approvals(&self) -> Result<Approvals, GatewayError> {
        let credential = credentials::read()?;
        self.approvals_with(&credential).await
    }

    pub async fn events(&self) -> Result<Vec<Event>, GatewayError> {
        let credential = credentials::read()?;
        self.events_with(&credential, EVENTS, &[("limit", EVENT_LIMIT)])
            .await
    }

    /// `job_id` comes from the renderer; the route gate accepts it only as a canonical UUID.
    pub async fn job_events(&self, job_id: &str) -> Result<Vec<Event>, GatewayError> {
        if !is_uuid(job_id) {
            return Err(GatewayError::Denied);
        }
        let credential = credentials::read()?;
        self.events_with(&credential, &format!("{JOBS}/{job_id}/events"), &[])
            .await
    }

    pub async fn presence(&self) -> Result<Vec<AgentPresence>, GatewayError> {
        let credential = credentials::read()?;
        self.get(&credential, AGENTS, &[]).await
    }

    pub async fn portfolio(&self) -> Result<workspace::Portfolio, GatewayError> {
        self.workspace_read(PORTFOLIO).await
    }

    pub async fn helpers(&self) -> Result<workspace::Helpers, GatewayError> {
        self.workspace_read(HELPERS).await
    }

    pub async fn schedules(&self) -> Result<workspace::Schedules, GatewayError> {
        self.workspace_read(SCHEDULES).await
    }

    pub async fn schedule_calendar(&self) -> Result<workspace::Calendar, GatewayError> {
        self.workspace_read(SCHEDULE_CALENDAR).await
    }

    async fn workspace_read<T: DeserializeOwned>(&self, path: &str) -> Result<T, GatewayError> {
        let credential = credentials::read()?;
        let mut value: Value = self.get(&credential, path, &[]).await?;
        workspace::redact(
            &mut value,
            &Scrub {
                secret: &credential.token,
            },
        );
        serde_json::from_value(value).map_err(|_| GatewayError::InvalidResponse)
    }

    async fn jobs_with(&self, credential: &Credential) -> Result<Vec<Job>, GatewayError> {
        let query = [("compact", "true"), ("limit", JOB_LIMIT)];
        let rows: Vec<Value> = self.get(credential, JOBS, &query).await?;
        let scrub = Scrub {
            secret: &credential.token,
        };
        Ok(rows.iter().map(|row| scrub.job(row)).collect())
    }

    async fn approvals_with(&self, credential: &Credential) -> Result<Approvals, GatewayError> {
        let view: ApprovalView = match self.get(credential, APPROVALS, &[]).await {
            Ok(view) => view,
            Err(GatewayError::NotFound) => {
                // Older gateways lack the separate approval route. They still
                // include pending decisions in the authenticated jobs list.
                let mut jobs = self.jobs_with(credential).await?;
                let truncated = jobs.len() >= JOB_LIMIT.parse::<usize>().unwrap_or(500);
                jobs.retain(|job| job.status == "needs_approval");
                jobs.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
                return Ok(Approvals { jobs, truncated });
            }
            Err(error) => return Err(error),
        };
        let scrub = Scrub {
            secret: &credential.token,
        };
        Ok(Approvals {
            jobs: view.jobs.iter().map(|row| scrub.job(row)).collect(),
            truncated: view.truncated,
        })
    }

    async fn events_with(
        &self,
        credential: &Credential,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<Vec<Event>, GatewayError> {
        let rows: Vec<Value> = self.get(credential, path, query).await?;
        let scrub = Scrub {
            secret: &credential.token,
        };
        Ok(rows.iter().map(|row| scrub.event(row)).collect())
    }

    /// The only HTTP request this bridge makes: an allowlisted GET with a bounded response.
    async fn get<T: DeserializeOwned>(
        &self,
        credential: &Credential,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, GatewayError> {
        let mut url = endpoint(&credential.origin, "GET", path)?;
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        let mut response = self
            .http
            .get(url)
            .timeout(READ_TIMEOUT)
            .bearer_auth(&credential.token)
            .send()
            .await
            .map_err(|_| GatewayError::Unavailable)?;
        match response.status().as_u16() {
            200..=299 => {}
            401 | 403 => return Err(GatewayError::Rejected),
            404 => return Err(GatewayError::NotFound),
            _ => return Err(GatewayError::Unavailable),
        }
        let mut document = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| GatewayError::Unavailable)?
        {
            if document.len() + chunk.len() > MAX_DOCUMENT {
                return Err(GatewayError::InvalidResponse);
            }
            document.extend_from_slice(&chunk);
        }
        decode(&document)
    }
}

fn decode<T: DeserializeOwned>(document: &[u8]) -> Result<T, GatewayError> {
    serde_json::from_slice(document).map_err(|_| GatewayError::InvalidResponse)
}

#[derive(Deserialize)]
struct ApprovalView {
    jobs: Vec<Value>,
    #[serde(default)]
    truncated: bool,
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// The webview may request activity, but cannot write frames, select a host, or see a wire payload.
#[derive(Default)]
pub struct Events {
    session: Option<(Credential, Socket)>,
}

impl Events {
    pub async fn next_event(&mut self) -> Result<GatewayEvent, GatewayError> {
        self.next_from(credentials::read).await
    }

    async fn next_from(
        &mut self,
        read_credential: impl Fn() -> Result<Credential, GatewayError>,
    ) -> Result<GatewayEvent, GatewayError> {
        for attempt in 0..2 {
            let credential = match read_credential() {
                Ok(credential) => credential,
                Err(error) => {
                    self.session = None;
                    return Err(error);
                }
            };
            if self
                .session
                .as_ref()
                .is_some_and(|(active, _)| *active != credential)
            {
                if let Some((_, mut socket)) = self.session.take() {
                    let _ = timeout(EVENT_WAIT, socket.close(None)).await;
                }
            }
            if self.session.is_none() {
                match timeout(IO_TIMEOUT, connect(&credential)).await {
                    Ok(Ok(socket)) => self.session = Some((credential, socket)),
                    Ok(Err(GatewayError::Rejected)) if attempt == 0 => continue,
                    Ok(Err(error)) => return Err(error),
                    Err(_) => return Err(GatewayError::Unavailable),
                }
            }
            let (_, socket) = self.session.as_mut().expect("connected socket");
            match timeout(EVENT_WAIT, activity(socket)).await {
                Ok(Ok(event)) => return Ok(event),
                Err(_) => return Ok(GatewayEvent::Idle),
                Ok(Err(error)) => {
                    self.session = None;
                    if attempt == 1 {
                        return Err(error);
                    }
                }
            }
        }
        Err(GatewayError::Rejected)
    }
}

#[derive(Deserialize)]
struct Frame {
    #[serde(rename = "type")]
    kind: String,
    payload: Option<AuthResult>,
}

#[derive(Deserialize)]
struct AuthResult {
    success: Option<bool>,
}

async fn connect(credential: &Credential) -> Result<Socket, GatewayError> {
    let url = endpoint(&credential.origin, "WS", BROADCAST)?;
    let limits = WebSocketConfig::default()
        .max_message_size(Some(MAX_FRAME))
        .max_frame_size(Some(MAX_FRAME));
    let (mut socket, _) = connect_async_with_config(url.as_str(), Some(limits), false)
        .await
        .map_err(|_| GatewayError::Unavailable)?;
    let auth = serde_json::json!({"type": "authenticate", "payload": {"token": &credential.token}});
    socket
        .send(Message::Text(auth.to_string().into()))
        .await
        .map_err(|_| GatewayError::Unavailable)?;
    while let Some(Ok(message)) = socket.next().await {
        match message {
            Message::Text(text) => {
                let frame: Frame = decode(text.as_bytes())?;
                return if frame.kind == "authenticated"
                    && frame.payload.and_then(|payload| payload.success) == Some(true)
                {
                    Ok(socket)
                } else {
                    Err(GatewayError::Rejected)
                };
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    Err(GatewayError::Rejected)
}

#[derive(Deserialize)]
struct EventHeader {
    #[serde(rename = "type")]
    kind: String,
}

async fn activity(socket: &mut Socket) -> Result<GatewayEvent, GatewayError> {
    while let Some(Ok(message)) = socket.next().await {
        match message {
            Message::Text(text) => {
                let frame: EventHeader = decode(text.as_bytes())?;
                if frame.kind == "event" {
                    return Ok(GatewayEvent::Activity);
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    Err(GatewayError::Unavailable)
}
