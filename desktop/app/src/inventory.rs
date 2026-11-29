//! Read-only projections of private node configuration and the OS task inventory.

use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::Read,
    path::Path,
};
use url::Url;

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InventoryError {
    Invalid,
    Unavailable,
    #[cfg(not(windows))]
    Unsupported,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NodeFile {
    nodes: Vec<Node>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Node {
    #[serde(default)]
    schema: NodeSchema,
    id: String,
    endpoint: String,
    #[serde(default)]
    health: NodeHealth,
    #[serde(default)]
    capabilities: BTreeMap<String, Capability>,
}

#[derive(Default, Deserialize, Serialize)]
enum NodeSchema {
    #[default]
    #[serde(rename = "bitcadence.node/1")]
    V1,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum NodeHealth {
    Ok,
    Degraded,
    Offline,
    #[default]
    Unknown,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum Capability {
    String(String),
    Boolean(bool),
    Integer(i64),
    Number(f64),
}

fn slug(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.as_bytes()[0].is_ascii_lowercase()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn parse_nodes(document: &str) -> Result<Vec<Node>, InventoryError> {
    let NodeFile { mut nodes } = toml::from_str(document).map_err(|_| InventoryError::Invalid)?;
    let mut ids = BTreeSet::new();
    for node in &mut nodes {
        let url = Url::parse(&node.endpoint).map_err(|_| InventoryError::Invalid)?;
        let (_, authority) = node
            .endpoint
            .split_once("://")
            .ok_or(InventoryError::Invalid)?;
        if !slug(&node.id)
            || !ids.insert(&node.id)
            || node.endpoint.len() > 1024
            || !matches!(url.scheme(), "http" | "https")
            || !url.has_host()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
            || authority
                .strip_suffix('/')
                .unwrap_or(authority)
                .contains(['/', '\\'])
            || node.capabilities.len() > 64
            || node.capabilities.iter().any(|(key, value)| {
                !slug(key) || matches!(value, Capability::Number(n) if !n.is_finite())
            })
        {
            return Err(InventoryError::Invalid);
        }
        node.endpoint = url.origin().ascii_serialization();
    }
    Ok(nodes)
}

pub fn nodes(home: &Path) -> Result<Vec<Node>, InventoryError> {
    let path = home.join("deployment").join("nodes.toml");
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(InventoryError::Unavailable),
    };
    if !file.metadata().is_ok_and(|meta| meta.is_file()) {
        return Err(InventoryError::Unavailable);
    }
    let mut document = String::new();
    file.take(64 * 1024 + 1)
        .read_to_string(&mut document)
        .map_err(|_| InventoryError::Invalid)?;
    if document.len() > 64 * 1024 {
        return Err(InventoryError::Invalid);
    }
    parse_nodes(&document)
}

#[derive(Deserialize, Serialize)]
pub struct ScheduledTask {
    path: String,
    state: TaskState,
    managed: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum TaskState {
    Ready,
    Running,
    Disabled,
    Queued,
    #[serde(other)]
    Unknown,
}

// These fields come from read-only Scheduler getters. Never traverse actions,
// arguments, credentials, or the task definition beyond the ownership marker.
#[cfg(windows)]
const SCHEDULER_QUERY: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$tasks = [Collections.Generic.List[object]]::new()
function Read-TaskFolder($folder) {
    foreach ($task in $folder.GetTasks(1)) {
        if ($tasks.Count -ge 2048) { throw 'Task inventory limit exceeded' }
        $state = switch ($task.State) {
            1 { 'disabled' }
            2 { 'queued' }
            3 { 'ready' }
            4 { 'running' }
            default { 'unknown' }
        }
        $managed = $false
        if ($task.Path -ceq ('\BitCadence Runtime ' + $sid)) {
            try { $managed = $task.Definition.RegistrationInfo.Description -ceq ('BitCadence managed runtime bootstrap for ' + $sid) }
            catch [UnauthorizedAccessException] { }
        }
        $tasks.Add(@{ path = if ($managed) { '\BitCadence Runtime' } else { $task.Path }; state = $state; managed = $managed })
    }
    foreach ($child in $folder.GetFolders(0)) {
        try { Read-TaskFolder $child }
        catch [UnauthorizedAccessException] { }
    }
}
Read-TaskFolder ($service.GetFolder('\'))
ConvertTo-Json -InputObject @($tasks.ToArray()) -Compress
"#;

#[cfg(windows)]
pub async fn scheduled_tasks() -> Result<Vec<ScheduledTask>, InventoryError> {
    use std::{path::PathBuf, process::Stdio, time::Duration};
    use tokio::{process::Command, time::timeout};

    let root = std::env::var_os("SystemRoot").ok_or(InventoryError::Unavailable)?;
    let shell = PathBuf::from(root).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    let mut command = Command::new(shell);
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", SCHEDULER_QUERY])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .kill_on_drop(true);
    let output = timeout(Duration::from_secs(8), command.output())
        .await
        .map_err(|_| InventoryError::Unavailable)?
        .map_err(|_| InventoryError::Unavailable)?;
    if !output.status.success() {
        return Err(InventoryError::Unavailable);
    }
    parse_tasks(&output.stdout)
}

#[cfg(any(windows, test))]
fn parse_tasks(input: &[u8]) -> Result<Vec<ScheduledTask>, InventoryError> {
    let mut tasks: Vec<ScheduledTask> =
        serde_json::from_slice(input).map_err(|_| InventoryError::Invalid)?;
    tasks.sort_by(|a, b| b.managed.cmp(&a.managed).then_with(|| a.path.cmp(&b.path)));
    Ok(tasks)
}

#[cfg(not(windows))]
pub async fn scheduled_tasks() -> Result<Vec<ScheduledTask>, InventoryError> {
    Err(InventoryError::Unsupported)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_nodes_project_to_the_versioned_schema() {
        let nodes = parse_nodes(
            r#"
            [[nodes]]
            id = "primary-node"
            endpoint = "https://node.example"
            [nodes.capabilities]
            worker = true
            memory-gb = 32
        "#,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(nodes).unwrap(),
            serde_json::json!([{
                "schema": "bitcadence.node/1", "id": "primary-node", "endpoint": "https://node.example",
                "health": "unknown", "capabilities": {"worker": true, "memory-gb": 32}
            }])
        );
        assert!(parse_nodes(
            r#"
            [[nodes]]
            id = "primary-node"
            endpoint = "https://user:example-token@node.example"
        "#
        )
        .is_err());
        assert!(parse_nodes(
            r#"
            [[nodes]]
            id = "primary-node"
            endpoint = "https://node.example/example-token/.."
        "#
        )
        .is_err());
    }

    #[test]
    fn inventory_keeps_unrecognized_entries_and_omits_action_fields() {
        let tasks = parse_tasks(
            br#"[
            {"path":"\\Legacy Worker","state":"ready","managed":false,"arguments":"example-token"},
            {"path":"\\BitCadence Runtime","state":"running","managed":true}
        ]"#,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(tasks).unwrap(),
            serde_json::json!([
                {"path":"\\BitCadence Runtime","state":"running","managed":true},
                {"path":"\\Legacy Worker","state":"ready","managed":false}
            ])
        );
    }
}
