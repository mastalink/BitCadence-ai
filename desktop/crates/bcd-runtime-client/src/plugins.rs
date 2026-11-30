//! The plugin routes of the runtime control API. Every method and path is built here from validated names.

use std::{collections::BTreeMap, io::Read, net::Ipv4Addr, time::Duration};

use reqwest::Method;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;

use crate::{
    owner::SignedGrant, read_token, receive, sign, Challenge, Heartbeat, RuntimeClient,
    RuntimeError,
};

const LIST: &str = "/v1/plugins";
/// A change rehashes plugin executables before it answers; a short timeout would report a made change as lost.
const CHANGE_TIMEOUT: Duration = Duration::from_secs(30);

/// A manifest `Name`: `^[a-z][a-z0-9-]{0,63}$`.
pub fn is_name(value: &str) -> bool {
    value.len() <= 64
        && value.starts_with(|first: char| first.is_ascii_lowercase())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn is_lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// A candidate fingerprint: 64 lowercase hex characters.
pub fn is_fingerprint(value: &str) -> bool {
    is_lower_hex(value, 64)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TrustOperation {
    Approve,
    Enable,
}

impl TrustOperation {
    pub fn name(self) -> &'static str {
        match self {
            Self::Approve => "approve",
            Self::Enable => "enable",
        }
    }
}

/// The complete allowlist. There is no way to name another method or path.
enum Route<'a> {
    List,
    Pause(&'a str),
    Trust(&'a str, TrustOperation),
    Action(&'a str, &'a str),
    Result(&'a str),
}

impl Route<'_> {
    fn request(&self) -> Result<(Method, String), RuntimeError> {
        let named = |value: &str| is_name(value).then_some(()).ok_or(RuntimeError::Rejected);
        Ok(match *self {
            Self::List => (Method::GET, LIST.to_owned()),
            Self::Pause(plugin) => {
                named(plugin)?;
                (Method::POST, format!("{LIST}/{plugin}/pause"))
            }
            Self::Trust(plugin, operation) => {
                named(plugin)?;
                (
                    Method::POST,
                    format!("{LIST}/{plugin}/{}", operation.name()),
                )
            }
            Self::Action(plugin, action) => {
                named(plugin)?;
                named(action)?;
                (Method::POST, format!("{LIST}/{plugin}/actions/{action}"))
            }
            Self::Result(run) => {
                if !is_lower_hex(run, 32) {
                    return Err(RuntimeError::Rejected);
                }
                (Method::GET, format!("{LIST}/actions/{run}"))
            }
        })
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginState {
    Ready,
    Paused,
    Review,
    /// The runtime sent something this client does not understand. Nothing is offered for it.
    #[default]
    #[serde(other)]
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct FileDiff {
    pub key: String,
    pub change: String,
    pub path: String,
    pub sha256: Option<String>,
    pub approved_path: Option<String>,
    pub approved_sha256: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Identity {
    pub instance: String,
    pub role: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Review {
    pub trust: String,
    pub manifest_sha256: String,
    pub approved_manifest_sha256: Option<String>,
    pub identity: Identity,
    pub commands: BTreeMap<String, Vec<String>>,
    pub files: Vec<FileDiff>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ParameterType {
    String,
    Integer,
    Boolean,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Parameter {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: ParameterType,
    #[serde(default)]
    pub choices: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ActionSpec {
    pub dangerous: bool,
    pub parameters: Vec<Parameter>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Plugin {
    #[serde(default)]
    pub id: String,
    pub state: PluginState,
    #[serde(default)]
    pub paused_by_owner: bool,
    pub error: Option<String>,
    pub trust: Option<String>,
    pub candidate: Option<Review>,
    #[serde(default)]
    pub actions: BTreeMap<String, ActionSpec>,
    /// Views and status documents stay untyped: the renderer validates them and shows an error card, so one bad
    /// view never hides the plugin or its neighbours.
    #[serde(default)]
    pub views: Value,
    #[serde(default)]
    pub status: Value,
    #[serde(default)]
    pub health: Value,
}

#[derive(Clone, Debug)]
pub struct PluginList {
    pub audience: String,
    pub plugins: Vec<Plugin>,
}

#[derive(Deserialize)]
struct Listing {
    audience: String,
    plugins: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ActionResult {
    pub plugin: String,
    pub action: String,
    pub outcome: String,
}

#[derive(Deserialize)]
struct Run {
    run: String,
}

#[derive(Deserialize)]
struct Done {
    ok: bool,
}

fn project(listing: Listing) -> PluginList {
    let plugins = listing
        .plugins
        .into_iter()
        .map(|(id, document)| {
            let mut plugin = serde_json::from_value::<Plugin>(document).unwrap_or_default();
            plugin.id = id;
            plugin
        })
        .collect();
    PluginList {
        audience: listing.audience,
        plugins,
    }
}

impl RuntimeClient {
    pub async fn plugins(&self) -> Result<PluginList, RuntimeError> {
        self.plugin_call(Route::List, None).await.map(project)
    }

    pub async fn pause_plugin(&self, plugin: &str) -> Result<(), RuntimeError> {
        let done: Done = self.plugin_call(Route::Pause(plugin), None).await?;
        done.ok.then_some(()).ok_or(RuntimeError::Rejected)
    }

    pub async fn change_trust(
        &self,
        plugin: &str,
        operation: TrustOperation,
        grant: &SignedGrant,
    ) -> Result<(), RuntimeError> {
        let body = serde_json::json!({ "grant": grant });
        let done: Done = self
            .plugin_call(Route::Trust(plugin, operation), Some(body))
            .await?;
        done.ok.then_some(()).ok_or(RuntimeError::Rejected)
    }

    /// Returns the run identifier. The outcome is read with `action_result`.
    pub async fn run_action(
        &self,
        plugin: &str,
        action: &str,
        parameters: &BTreeMap<String, Value>,
        grant: &SignedGrant,
    ) -> Result<String, RuntimeError> {
        let body = serde_json::json!({ "parameters": parameters, "grant": grant });
        let Run { run } = self
            .plugin_call(Route::Action(plugin, action), Some(body))
            .await?;
        Ok(run)
    }

    pub async fn action_result(&self, run: &str) -> Result<ActionResult, RuntimeError> {
        self.plugin_call(Route::Result(run), None).await
    }

    async fn plugin_call<T: DeserializeOwned>(
        &self,
        route: Route<'_>,
        body: Option<Value>,
    ) -> Result<T, RuntimeError> {
        let (method, path) = route.request()?;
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
        let authorization = sign(token.trim(), &challenge.challenge, method.as_str(), &path)?;
        let changes = method == Method::POST;
        let mut request = self
            .http
            .request(method, format!("{base}{path}"))
            .header(reqwest::header::AUTHORIZATION, authorization);
        if let Some(body) = body {
            request = request.json(&body);
        }
        if changes {
            request = request.timeout(CHANGE_TIMEOUT);
        }
        receive(request).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_binds_method_and_path() {
        let run = "0123456789abcdef".repeat(2);
        for (route, method, path) in [
            (Route::List, Method::GET, "/v1/plugins".to_owned()),
            (
                Route::Pause("example-hello"),
                Method::POST,
                "/v1/plugins/example-hello/pause".into(),
            ),
            (
                Route::Trust("example-hello", TrustOperation::Approve),
                Method::POST,
                "/v1/plugins/example-hello/approve".into(),
            ),
            (
                Route::Trust("example-hello", TrustOperation::Enable),
                Method::POST,
                "/v1/plugins/example-hello/enable".into(),
            ),
            (
                Route::Action("example-hello", "greet"),
                Method::POST,
                "/v1/plugins/example-hello/actions/greet".into(),
            ),
            (
                Route::Result(&run),
                Method::GET,
                format!("/v1/plugins/actions/{run}"),
            ),
        ] {
            assert_eq!(route.request().unwrap(), (method, path));
        }
    }

    #[test]
    fn crafted_names_never_become_paths() {
        let long = "a".repeat(65);
        for bad in [
            "",
            "..",
            "a/b",
            "a?x=1",
            "a#x",
            "a%2f",
            "A",
            "-a",
            "a b",
            "é",
            long.as_str(),
        ] {
            assert!(Route::Pause(bad).request().is_err(), "{bad}");
            assert!(
                Route::Trust(bad, TrustOperation::Approve)
                    .request()
                    .is_err(),
                "{bad}"
            );
            assert!(Route::Action("example", bad).request().is_err(), "{bad}");
            assert!(Route::Result(bad).request().is_err(), "{bad}");
        }
        assert!(Route::Result(&"A".repeat(32)).request().is_err());
    }

    #[test]
    fn one_unreadable_plugin_does_not_hide_the_others() {
        let listing: Listing = serde_json::from_value(serde_json::json!({
            "audience": "example",
            "plugins": {
                "broken": {"state": "ready", "actions": "not a map"},
                "odd-view": {"state": "ready", "views": {"overview": 7}, "secret_field": "dropped"},
                "later": {"state": "something-new"}
            }
        }))
        .unwrap();
        let plugins = project(listing).plugins;
        let states: Vec<_> = plugins.iter().map(|p| (p.id.as_str(), p.state)).collect();
        assert_eq!(
            states,
            [
                ("broken", PluginState::Unknown),
                ("later", PluginState::Unknown),
                ("odd-view", PluginState::Ready),
            ]
        );
        assert_eq!(plugins[2].views, serde_json::json!({"overview": 7}));
        assert!(!serde_json::to_string(&plugins).unwrap().contains("dropped"));
    }
}
