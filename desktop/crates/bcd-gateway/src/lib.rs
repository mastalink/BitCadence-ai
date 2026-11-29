//! Native gateway transport. The UI receives fixed types, never wire frames or headers.
#![deny(unsafe_code)]

mod credentials;
#[cfg(test)]
mod tests;

use std::time::Duration;

use credentials::Credential;
use futures_util::{SinkExt, StreamExt};
use reqwest::{redirect::Policy, Url};
use serde::{Deserialize, Serialize};
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};

const JOBS: &str = "/api/jobs";
const AGENTS: &str = "/api/agents";
const BROADCAST: &str = "/ws/broadcast";
const IO_TIMEOUT: Duration = Duration::from_secs(8);
const EVENT_WAIT: Duration = Duration::from_secs(3);
const MAX_DOCUMENT: usize = 1024 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GatewayError {
    NotEnrolled,
    CredentialUnavailable,
    Denied,
    Unavailable,
    Rejected,
    InvalidResponse,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct JobSample {
    pub recent_jobs: usize,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GatewayEvent {
    Activity,
    Idle,
}

fn allowed(method: &str, raw_path: &str) -> bool {
    matches!(
        (method, raw_path),
        ("GET", JOBS | AGENTS) | ("WS", BROADCAST)
    )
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

    pub async fn job_sample(&self) -> Result<JobSample, GatewayError> {
        #[derive(Deserialize)]
        struct Job {}
        let jobs: Vec<Job> = self
            .read(JOBS, &[("compact", "true"), ("limit", "100")])
            .await?;
        Ok(JobSample {
            recent_jobs: jobs.len(),
        })
    }

    pub async fn presence(&self) -> Result<Vec<AgentPresence>, GatewayError> {
        self.read(AGENTS, &[]).await
    }

    async fn read<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, GatewayError> {
        let credential = credentials::read()?;
        let mut url = endpoint(&credential.origin, "GET", path)?;
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        let mut response = self
            .http
            .get(url)
            .bearer_auth(&credential.token)
            .send()
            .await
            .map_err(|_| GatewayError::Unavailable)?;
        if !response.status().is_success() {
            return Err(GatewayError::Rejected);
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
        serde_json::from_slice(&document).map_err(|_| GatewayError::InvalidResponse)
    }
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
        .max_message_size(Some(MAX_DOCUMENT))
        .max_frame_size(Some(MAX_DOCUMENT));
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
                let frame: Frame = serde_json::from_str(text.as_str())
                    .map_err(|_| GatewayError::InvalidResponse)?;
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

async fn activity(socket: &mut Socket) -> Result<GatewayEvent, GatewayError> {
    #[derive(Deserialize)]
    struct EventHeader {
        #[serde(rename = "type")]
        kind: String,
    }

    while let Some(Ok(message)) = socket.next().await {
        match message {
            Message::Text(text) => {
                let frame: EventHeader = serde_json::from_str(text.as_str())
                    .map_err(|_| GatewayError::InvalidResponse)?;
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
