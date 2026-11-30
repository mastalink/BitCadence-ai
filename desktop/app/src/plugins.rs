//! Plugin IPC. The webview names a plugin, an action and the fingerprint it displayed. Native code reads the
//! runtime again, shows the confirmation from that fresh read, and only then signs an owner grant.

use std::{collections::BTreeMap, path::PathBuf};

use bcd_runtime_client::{
    check_parameters, is_fingerprint, is_name, ActionResult, OwnerKey, OwnerSetup, Plugin,
    PluginList, PluginState, RuntimeClient, RuntimeError, TrustOperation,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{State, WebviewWindow};
use tokio::sync::Mutex;

use crate::{confirm::confirm, NativeClients};

/// Files named in the approval dialog. The screen lists all of them; the fingerprint binds all of them.
const DIALOG_FILES: usize = 12;

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginError {
    Offline,
    CredentialUnavailable,
    Rejected,
    InvalidResponse,
    OwnerNotSetUp,
    /// The plugin is no longer what the screen showed.
    Changed,
    NeedsUserVerification,
    Busy,
}

impl From<RuntimeError> for PluginError {
    fn from(error: RuntimeError) -> Self {
        match error {
            RuntimeError::Offline => Self::Offline,
            RuntimeError::CredentialUnavailable => Self::CredentialUnavailable,
            RuntimeError::Rejected => Self::Rejected,
            RuntimeError::InvalidResponse => Self::InvalidResponse,
        }
    }
}

/// One owner operation at a time, so confirmation dialogs cannot stack.
pub struct Plugins {
    home: Result<PathBuf, RuntimeError>,
    operation: Mutex<()>,
}

impl Plugins {
    pub fn new(home: Result<PathBuf, RuntimeError>) -> Self {
        Self {
            home,
            operation: Mutex::default(),
        }
    }

    fn owner(&self) -> Result<(OwnerKey, OwnerSetup), PluginError> {
        let home = self.home.as_ref().map_err(|_| PluginError::Offline)?;
        let key = OwnerKey::load_or_create()?;
        let setup = key.setup(home);
        Ok((key, setup))
    }

    fn ready_owner(&self) -> Result<(OwnerKey, OwnerSetup), PluginError> {
        let (key, setup) = self.owner()?;
        if !setup.ready {
            return Err(PluginError::OwnerNotSetUp);
        }
        Ok((key, setup))
    }
}

fn runtime(clients: &NativeClients) -> Result<&RuntimeClient, PluginError> {
    Ok(clients.runtime.as_ref().map_err(|error| *error)?)
}

fn find(list: PluginList, plugin: &str) -> Result<(String, Plugin), PluginError> {
    list.plugins
        .into_iter()
        .find(|candidate| candidate.id == plugin)
        .map(|found| (list.audience, found))
        .ok_or(PluginError::Changed)
}

/// Dialog text is plain ASCII: control, bidirectional and look-alike characters are shown as escapes.
fn visible(text: &str) -> String {
    text.chars()
        .map(|unit| match unit {
            ' '..='~' => unit.to_string(),
            _ => unit.escape_unicode().to_string(),
        })
        .collect()
}

/// The fingerprint the owner saw must be the one the runtime reports now.
fn expect_trust(
    plugin: &Plugin,
    operation: TrustOperation,
    trust: &str,
) -> Result<(), PluginError> {
    let current = match operation {
        TrustOperation::Approve if plugin.state == PluginState::Review => plugin
            .candidate
            .as_ref()
            .map(|review| review.trust.as_str()),
        TrustOperation::Enable if plugin.state == PluginState::Paused => plugin.trust.as_deref(),
        _ => None,
    };
    (current == Some(trust))
        .then_some(())
        .ok_or(PluginError::Changed)
}

fn trust_question(plugin: &Plugin, operation: TrustOperation, trust: &str) -> String {
    let id = visible(&plugin.id);
    if operation == TrustOperation::Enable {
        return format!(
            "Turn the plugin \"{id}\" back on? Its commands can run again.\n\nFingerprint {trust}"
        );
    }
    let mut text = format!(
        "Approve the plugin \"{id}\"?\n\nIts programs run on this computer with your access.\n\nFingerprint {trust}\n"
    );
    if let Some(review) = &plugin.candidate {
        text.push_str(&format!(
            "Runs as {} ({})\n",
            visible(&review.identity.instance),
            visible(&review.identity.role)
        ));
        let changed: Vec<_> = review
            .files
            .iter()
            .filter(|file| file.change != "same")
            .collect();
        for file in changed.iter().take(DIALOG_FILES) {
            let hash: String = file
                .sha256
                .iter()
                .flat_map(|hash| hash.chars())
                .take(16)
                .collect();
            text.push_str(&format!(
                "\n{}: {} {}",
                visible(&file.change),
                visible(&file.path),
                visible(&hash)
            ));
        }
        if changed.len() > DIALOG_FILES {
            text.push_str(&format!(
                "\nand {} more, listed on the Plugins screen",
                changed.len() - DIALOG_FILES
            ));
        }
    }
    text
}

fn action_question(plugin: &str, action: &str, parameters: &BTreeMap<String, Value>) -> String {
    let mut text = format!(
        "Run the action \"{}\" of the plugin \"{}\" as the owner?",
        visible(action),
        visible(plugin)
    );
    if !parameters.is_empty() {
        text.push('\n');
    }
    for (name, value) in parameters {
        text.push_str(&format!(
            "\n{} = {}",
            visible(name),
            visible(&value.to_string())
        ));
    }
    text
}

#[derive(Serialize)]
pub struct Overview {
    plugins: Vec<Plugin>,
    /// Absent when the credential store is unavailable; approving and actions are then off.
    owner: Option<OwnerSetup>,
}

#[derive(Debug, Serialize)]
pub struct Outcome {
    /// False when the owner answered no in the native dialog.
    confirmed: bool,
    run: Option<String>,
}

const CANCELLED: Outcome = Outcome {
    confirmed: false,
    run: None,
};

#[tauri::command]
pub async fn plugin_list(
    clients: State<'_, NativeClients>,
    plugins: State<'_, Plugins>,
) -> Result<Overview, PluginError> {
    let list = runtime(&clients)?.plugins().await?;
    Ok(Overview {
        plugins: list.plugins,
        owner: plugins.owner().ok().map(|(_, setup)| setup),
    })
}

#[tauri::command]
pub async fn plugin_pause(
    clients: State<'_, NativeClients>,
    plugin: String,
) -> Result<(), PluginError> {
    // Stopping something needs no dialog and never waits behind one.
    Ok(runtime(&clients)?.pause_plugin(&plugin).await?)
}

async fn change_trust(
    window: WebviewWindow,
    clients: &NativeClients,
    plugins: &Plugins,
    operation: TrustOperation,
    plugin: &str,
    trust: &str,
) -> Result<Outcome, PluginError> {
    if !is_name(plugin) || !is_fingerprint(trust) {
        return Err(PluginError::Rejected);
    }
    let _guard = plugins
        .operation
        .try_lock()
        .map_err(|_| PluginError::Busy)?;
    let client = runtime(clients)?;
    let (key, owner) = plugins.ready_owner()?;
    let (audience, found) = find(client.plugins().await?, plugin)?;
    expect_trust(&found, operation, trust)?;
    if !confirm(window, trust_question(&found, operation, trust)).await? {
        return Ok(CANCELLED);
    }
    // Signed after the answer, so the grant's short life starts now. The runtime refuses it if the plugin
    // changed while the dialog was open.
    let grant = key.trust_grant(&owner.instance, &audience, plugin, operation, trust)?;
    client.change_trust(plugin, operation, &grant).await?;
    Ok(Outcome {
        confirmed: true,
        run: None,
    })
}

#[tauri::command]
pub async fn plugin_approve(
    window: WebviewWindow,
    clients: State<'_, NativeClients>,
    plugins: State<'_, Plugins>,
    plugin: String,
    trust: String,
) -> Result<Outcome, PluginError> {
    change_trust(
        window,
        &clients,
        &plugins,
        TrustOperation::Approve,
        &plugin,
        &trust,
    )
    .await
}

#[tauri::command]
pub async fn plugin_enable(
    window: WebviewWindow,
    clients: State<'_, NativeClients>,
    plugins: State<'_, Plugins>,
    plugin: String,
    trust: String,
) -> Result<Outcome, PluginError> {
    change_trust(
        window,
        &clients,
        &plugins,
        TrustOperation::Enable,
        &plugin,
        &trust,
    )
    .await
}

#[tauri::command]
pub async fn plugin_run_action(
    window: WebviewWindow,
    clients: State<'_, NativeClients>,
    plugins: State<'_, Plugins>,
    plugin: String,
    action: String,
    trust: String,
    parameters: BTreeMap<String, Value>,
) -> Result<Outcome, PluginError> {
    if !is_name(&plugin) || !is_name(&action) || !is_fingerprint(&trust) {
        return Err(PluginError::Rejected);
    }
    let _guard = plugins
        .operation
        .try_lock()
        .map_err(|_| PluginError::Busy)?;
    let client = runtime(&clients)?;
    let (key, owner) = plugins.ready_owner()?;
    let (audience, found) = find(client.plugins().await?, &plugin)?;
    if found.state != PluginState::Ready || found.trust.as_deref() != Some(trust.as_str()) {
        return Err(PluginError::Changed);
    }
    let spec = found.actions.get(&action).ok_or(PluginError::Changed)?;
    if spec.dangerous {
        return Err(PluginError::NeedsUserVerification);
    }
    check_parameters(spec, &parameters)?;
    if !confirm(window, action_question(&plugin, &action, &parameters)).await? {
        return Ok(CANCELLED);
    }
    let grant = key.action_grant(
        &owner.instance,
        &audience,
        &plugin,
        &action,
        &parameters,
        &trust,
    )?;
    let run = client
        .run_action(&plugin, &action, &parameters, &grant)
        .await?;
    Ok(Outcome {
        confirmed: true,
        run: Some(run),
    })
}

#[tauri::command]
pub async fn plugin_action_result(
    clients: State<'_, NativeClients>,
    run: String,
) -> Result<ActionResult, PluginError> {
    Ok(runtime(&clients)?.action_result(&run).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn review_plugin(files: usize) -> Plugin {
        let files: Vec<Value> = (0..files)
            .map(|index| {
                serde_json::json!({
                    "key": format!("status/{index}"), "change": "added", "path": format!("file-{index}\u{202e}"),
                    "sha256": "c".repeat(64), "approved_path": null, "approved_sha256": null
                })
            })
            .collect();
        serde_json::from_value(serde_json::json!({
            "id": "example-hello", "state": "review",
            "candidate": {
                "trust": "a".repeat(64), "manifest_sha256": "b".repeat(64), "approved_manifest_sha256": null,
                "identity": {"instance": "example-hello-agent", "role": "plugin"}, "commands": {}, "files": files
            }
        }))
        .unwrap()
    }

    #[test]
    fn only_the_displayed_fingerprint_in_the_right_state_can_be_confirmed() {
        let plugin = review_plugin(1);
        let shown = "a".repeat(64);
        assert_eq!(
            expect_trust(&plugin, TrustOperation::Approve, &shown),
            Ok(())
        );
        assert_eq!(
            expect_trust(&plugin, TrustOperation::Approve, &"d".repeat(64)),
            Err(PluginError::Changed)
        );
        assert_eq!(
            expect_trust(&plugin, TrustOperation::Enable, &shown),
            Err(PluginError::Changed)
        );
    }

    #[test]
    fn dialog_text_is_ascii_and_bounded() {
        let question = trust_question(
            &review_plugin(DIALOG_FILES + 3),
            TrustOperation::Approve,
            &"a".repeat(64),
        );
        assert!(question.is_ascii());
        assert!(question.contains("\\u{202e}"));
        assert!(question.contains("and 3 more"));
        assert!(!question.contains(&format!("file-{DIALOG_FILES}\\")));
        let parameters = BTreeMap::from([(
            "name".to_owned(),
            serde_json::json!("safe\u{202e}txt.exe \u{430}"),
        )]);
        let question = action_question("example-hello", "greet", &parameters);
        assert!(question.is_ascii());
        assert!(question.contains("name = \"safe\\u{202e}txt.exe \\u{430}\""));
    }
}
