//! Native-only client for the per-user runtime control API.
#![forbid(unsafe_code)]

use std::{
    io::Read,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    time::Duration,
};

use hmac::{Hmac, Mac};
use reqwest::{redirect::Policy, Client, RequestBuilder};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::Sha256;

const RUNTIME_STATUS: &str = "/v1/runtime";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeError {
    Offline,
    CredentialUnavailable,
    Rejected,
    InvalidResponse,
}

#[derive(Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeState {
    Starting,
    Running,
    Maintenance,
    Stopping,
    Stopped,
    Crashed,
    Observing,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Eq, PartialEq, Deserialize, Serialize)]
pub struct RuntimeStatus {
    pub state: RuntimeState,
    pub stop_active: bool,
    pub maintenance: bool,
}

#[derive(Deserialize)]
struct Heartbeat {
    control_port: u16,
}

#[derive(Deserialize)]
struct Challenge {
    challenge: String,
}

pub struct RuntimeClient {
    home: PathBuf,
    http: Client,
}

impl RuntimeClient {
    pub fn new(home: PathBuf) -> Result<Self, RuntimeError> {
        let http = Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .map_err(|_| RuntimeError::Offline)?;
        Ok(Self { home, http })
    }

    pub async fn status(&self) -> Result<RuntimeStatus, RuntimeError> {
        let mut heartbeat = Vec::new();
        std::fs::File::open(self.home.join("runtime").join("heartbeat.json"))
            .map_err(|_| RuntimeError::Offline)?
            .take(1024 * 1024)
            .read_to_end(&mut heartbeat)
            .map_err(|_| RuntimeError::Offline)?;
        let Heartbeat { control_port } =
            serde_json::from_slice(&heartbeat).map_err(|_| RuntimeError::Offline)?;
        if control_port == 0 {
            return Err(RuntimeError::Offline);
        }
        let base = format!("http://{}:{control_port}", Ipv4Addr::LOCALHOST);
        let token = read_token(&self.home.join("agentd.token"))?;
        let challenge: Challenge =
            receive(self.http.get(format!("{base}/v1/auth-challenge"))).await?;
        let authorization = sign(token.trim(), &challenge.challenge, "GET", RUNTIME_STATUS)?;
        receive(
            self.http
                .get(format!("{base}{RUNTIME_STATUS}"))
                .header(reqwest::header::AUTHORIZATION, authorization),
        )
        .await
    }
}

fn read_token(path: &Path) -> Result<String, RuntimeError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = path
            .metadata()
            .map_err(|_| RuntimeError::CredentialUnavailable)?
            .permissions()
            .mode();
        if mode & 0o077 != 0 {
            return Err(RuntimeError::CredentialUnavailable);
        }
    }
    // On Windows the runtime creates and restricts this file to the current user SID.
    let mut token = String::new();
    std::fs::File::open(path)
        .map_err(|_| RuntimeError::CredentialUnavailable)?
        .take(513)
        .read_to_string(&mut token)
        .map_err(|_| RuntimeError::CredentialUnavailable)?;
    if token.trim().is_empty() || token.len() > 512 {
        return Err(RuntimeError::CredentialUnavailable);
    }
    Ok(token)
}

fn sign(
    token: &str,
    challenge: &str,
    method: &str,
    path: &str,
) -> Result<reqwest::header::HeaderValue, RuntimeError> {
    if challenge.len() != 64 || !challenge.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(RuntimeError::InvalidResponse);
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(token.as_bytes())
        .map_err(|_| RuntimeError::CredentialUnavailable)?;
    mac.update(format!("bitcadence-agentd-v1\n{challenge}\n{method}\n{path}").as_bytes());
    let proof = format!("{:x}", mac.finalize().into_bytes());
    let mut authorization =
        reqwest::header::HeaderValue::from_str(&format!("Agentd-HMAC {challenge}:{proof}"))
            .map_err(|_| RuntimeError::InvalidResponse)?;
    authorization.set_sensitive(true);
    Ok(authorization)
}

async fn receive<T: DeserializeOwned>(request: RequestBuilder) -> Result<T, RuntimeError> {
    let mut response = request.send().await.map_err(|_| RuntimeError::Offline)?;
    if !response.status().is_success() {
        return Err(RuntimeError::Rejected);
    }
    let mut document = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| RuntimeError::Offline)? {
        if document.len() + chunk.len() > 1024 * 1024 {
            return Err(RuntimeError::InvalidResponse);
        }
        document.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&document).map_err(|_| RuntimeError::InvalidResponse)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_the_same_wire_message_as_the_runtime() {
        // Independent fixture from mco.agentd.tokens.sign_control_request.
        let challenge = "0123456789abcdef".repeat(4);
        let authorization = sign("example-token", &challenge, "GET", RUNTIME_STATUS).unwrap();
        let expected = format!("Agentd-HMAC {challenge}:72736a1625d1ac082372ea23e05dfea8654ced2d88701c53536bcc4ef75cc6fc");
        assert_eq!(authorization, expected);
        assert!(authorization.is_sensitive());
        assert_eq!(
            sign("example-token", "invalid", "GET", RUNTIME_STATUS),
            Err(RuntimeError::InvalidResponse)
        );
    }

    #[test]
    fn status_projection_drops_server_data_outside_the_webview_contract() {
        let status: RuntimeStatus = serde_json::from_str(
            r#"{"state":"running","maintenance":false,"stop_active":false,"config_error":"example-token","control_port":18790}"#,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({"state":"running","maintenance":false,"stop_active":false})
        );
    }
}
