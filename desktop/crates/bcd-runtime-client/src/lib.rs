//! Native-only client for the per-user runtime control API.
#![deny(unsafe_code)]

use std::{
    fs::{File, OpenOptions},
    io::Read,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    time::Duration,
};

use hmac::{Hmac, Mac};
use reqwest::{redirect::Policy, Client, RequestBuilder};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::Sha256;

mod machine;
mod owner;
mod plugins;
use machine::Route;
pub use machine::{Action, LogEntry, ProcessState, Worker};
pub use owner::{check_parameters, OwnerKey, OwnerSetup, SignedGrant};
pub use plugins::{
    is_fingerprint, is_name, ActionResult, ActionSpec, FileDiff, Identity, Parameter,
    ParameterType, Plugin, PluginList, PluginState, Review, TrustOperation,
};

#[cfg(windows)]
mod token_windows;

const RUNTIME_STATUS: &str = "/v1/runtime";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeError {
    Offline,
    CredentialUnavailable,
    Rejected,
    InvalidResponse,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeState {
    Starting,
    Running,
    Maintenance,
    Quiesced,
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
        self.call(Route::Status).await
    }

    async fn call<T: DeserializeOwned>(&self, route: Route) -> Result<T, RuntimeError> {
        let heartbeat = read_local(&self.home.join("runtime").join("heartbeat.json"))?;
        let Heartbeat { control_port } =
            serde_json::from_slice(&heartbeat).map_err(|_| RuntimeError::Offline)?;
        if control_port == 0 {
            return Err(RuntimeError::Offline);
        }
        let base = format!("http://{}:{control_port}", Ipv4Addr::LOCALHOST);
        let (method, target, token_file) = route.request();
        let token = read_token(&self.home.join(token_file))?;
        let challenge: Challenge =
            receive(self.http.get(format!("{base}/v1/auth-challenge"))).await?;
        let authorization = sign(token.trim(), &challenge.challenge, method.as_str(), target)?;
        let mut request = self
            .http
            .request(method, format!("{base}{target}"))
            .header(reqwest::header::AUTHORIZATION, authorization);
        if let Some(body) = route.body() {
            request = request.json(&body);
        }
        receive(request).await
    }
}

fn read_local(path: &Path) -> Result<Vec<u8>, RuntimeError> {
    let mut data = Vec::new();
    File::open(path)
        .map_err(|_| RuntimeError::Offline)?
        .take(1024 * 1024 + 1)
        .read_to_end(&mut data)
        .map_err(|_| RuntimeError::Offline)?;
    if data.len() > 1024 * 1024 {
        return Err(RuntimeError::InvalidResponse);
    }
    Ok(data)
}

fn read_token(path: &Path) -> Result<String, RuntimeError> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Nonblocking open lets validation reject special files such as FIFOs.
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options
        .open(path)
        .map_err(|_| RuntimeError::CredentialUnavailable)?;
    if !is_private_token(&file) {
        return Err(RuntimeError::CredentialUnavailable);
    }

    let mut token = String::new();
    file.take(513)
        .read_to_string(&mut token)
        .map_err(|_| RuntimeError::CredentialUnavailable)?;
    if token.trim().is_empty() || token.len() > 512 {
        return Err(RuntimeError::CredentialUnavailable);
    }
    Ok(token)
}

#[cfg(unix)]
fn is_private_token(file: &std::fs::File) -> bool {
    use std::os::unix::fs::PermissionsExt;
    file.metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o077 == 0)
}

#[cfg(windows)]
use token_windows::is_private_token;

#[cfg(not(any(unix, windows)))]
fn is_private_token(_: &std::fs::File) -> bool {
    false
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

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use std::{fs, os::windows::fs::symlink_file, process::Command};

    const TOKEN: &str = "example-token\n";

    fn current_sid() -> String {
        let output = Command::new("whoami")
            .args(["/user", "/fo", "csv", "/nh"])
            .output()
            .unwrap();
        assert!(output.status.success());
        let row = String::from_utf8_lossy(&output.stdout);
        let (_, sid) = row.trim().rsplit_once(',').unwrap();
        let sid = sid.trim_matches('"');
        assert!(sid.starts_with("S-1-"));
        format!("*{sid}")
    }

    fn icacls(path: &Path, args: &[&str]) -> String {
        let output = Command::new("icacls")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success(),
            "{stdout}{}",
            String::from_utf8_lossy(&output.stderr)
        );
        stdout.into_owned()
    }

    fn owner_only_token(path: &Path) {
        fs::write(path, TOKEN).unwrap();
        let sid = current_sid();
        icacls(path, &["/grant:r", &format!("{sid}:F"), "/inheritance:r"]);
        icacls(path, &["/setowner", &sid]);
    }

    #[test]
    fn accepts_owner_only_token() {
        let temp = tempfile::tempdir().unwrap();
        let token = temp.path().join("agentd.token");
        owner_only_token(&token);
        assert_eq!(read_token(&token).as_deref(), Ok(TOKEN));
    }

    #[test]
    fn rejects_everyone_read_access() {
        let temp = tempfile::tempdir().unwrap();
        let token = temp.path().join("agentd.token");
        owner_only_token(&token);
        icacls(&token, &["/grant", "*S-1-1-0:R"]);
        assert_eq!(read_token(&token), Err(RuntimeError::CredentialUnavailable));
    }

    #[test]
    fn rejects_inherited_users_access() {
        let temp = tempfile::tempdir().unwrap();
        let sid = current_sid();
        icacls(
            temp.path(),
            &[
                "/grant:r",
                &format!("{sid}:(OI)(CI)F"),
                "*S-1-5-32-545:(OI)(CI)R",
                "/inheritance:r",
            ],
        );
        let token = temp.path().join("agentd.token");
        fs::write(&token, TOKEN).unwrap();
        icacls(&token, &["/setowner", &sid]);
        assert!(icacls(&token, &[])
            .lines()
            .any(|line| line.contains("(I)(R)")));
        assert_eq!(read_token(&token), Err(RuntimeError::CredentialUnavailable));
    }

    #[test]
    fn rejects_symlink_to_owner_only_token() {
        let temp = tempfile::tempdir().unwrap();
        let token = temp.path().join("target.token");
        owner_only_token(&token);
        assert_eq!(read_token(&token).as_deref(), Ok(TOKEN));
        let link = temp.path().join("agentd.token");
        symlink_file(&token, &link).unwrap();
        assert_eq!(read_token(&link), Err(RuntimeError::CredentialUnavailable));
    }
}
