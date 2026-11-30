//! herdr's JSON CLI: the TUI is never parsed. Every call is windowless, bounded and time limited.

use std::{
    process::Stdio,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

use crate::{CockpitError, Herdr};

const CALL_TIMEOUT: Duration = Duration::from_secs(10);
const SERVER_WAIT: Duration = Duration::from_secs(15);
const MAX_OUTPUT: u64 = 1024 * 1024;
const MAX_READ: usize = 64 * 1024;
const MAX_PANES: usize = 256;
const READ_LINES: &str = "200";
const JOBS_WORKSPACE: &str = "jobs";
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct Pane {
    pub id: String,
    pub label: String,
    pub workspace: String,
    pub agent_status: String,
}

#[derive(Debug, Serialize)]
pub struct Panes {
    pub server_running: bool,
    pub panes: Vec<Pane>,
}

#[derive(Deserialize)]
struct RawPane {
    pane_id: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    workspace_id: Option<String>,
    #[serde(default)]
    agent_status: Option<String>,
}

#[derive(Deserialize)]
struct RawWorkspace {
    workspace_id: String,
    #[serde(default)]
    label: Option<String>,
}

/// An id herdr gave us, sent back as an argument: never something that reads as an option.
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.:".contains(&byte))
}

fn valid_label(label: &str) -> bool {
    label.len() <= 64
        && label.starts_with(|first: char| first.is_ascii_alphanumeric())
        && !label.ends_with(' ')
        && label
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b" -_.:".contains(&byte))
}

/// The line is typed into a shell, so a control character could end it and start another.
/// Format characters that reorder text would make the confirmation read differently from what runs.
fn valid_command(command: &str) -> bool {
    !command.trim().is_empty()
        && command.len() <= 4096
        && !command.starts_with('-')
        && !command.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

fn list<T: for<'de> Deserialize<'de>>(value: &Value, key: &str) -> Result<Vec<T>, CockpitError> {
    match value.get("result").and_then(|result| result.get(key)) {
        Some(items) => serde_json::from_value(items.clone()).map_err(|_| CockpitError::Failed),
        None => Err(CockpitError::Failed),
    }
}

fn id_at(value: &Value, pointer: &str) -> Result<String, CockpitError> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .filter(|id| valid_id(id))
        .map(str::to_owned)
        .ok_or(CockpitError::Failed)
}

impl Herdr {
    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.exe);
        command
            .args(["--session", &self.session])
            .args(args)
            .stdin(Stdio::null());
        command
    }

    async fn call(&self, args: &[&str]) -> Result<String, CockpitError> {
        let mut command = self.command(args);
        command
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW);
        let run = async {
            let mut child = command.spawn().map_err(|_| CockpitError::Failed)?;
            let mut output = Vec::new();
            child
                .stdout
                .take()
                .ok_or(CockpitError::Failed)?
                .take(MAX_OUTPUT + 1)
                .read_to_end(&mut output)
                .await
                .map_err(|_| CockpitError::Failed)?;
            if output.len() as u64 > MAX_OUTPUT {
                return Err(CockpitError::Failed);
            }
            let status = child.wait().await.map_err(|_| CockpitError::Failed)?;
            if !status.success() {
                return Err(CockpitError::Failed);
            }
            Ok(String::from_utf8_lossy(&output).into_owned())
        };
        timeout(CALL_TIMEOUT, run)
            .await
            .map_err(|_| CockpitError::Failed)?
    }

    async fn json(&self, args: &[&str]) -> Result<Value, CockpitError> {
        serde_json::from_str(self.call(args).await?.trim()).map_err(|_| CockpitError::Failed)
    }

    async fn server_running(&self) -> Result<bool, CockpitError> {
        if !self.exe.is_file() {
            return Err(CockpitError::Absent);
        }
        // As in `mco.cockpit`, a failing status call means "not running".
        Ok(self
            .call(&["status", "server"])
            .await
            .is_ok_and(|out| out.contains("status: running")))
    }

    /// Start the headless server if it is not up. It is started here, hidden and in its own process group,
    /// so it is never a child of the terminal client and outlives the view and the desktop.
    pub async fn ensure_server(&self) -> Result<(), CockpitError> {
        if self.server_running().await? {
            return Ok(());
        }
        let mut command = self.command(&["server"]);
        command.stdout(Stdio::null()).stderr(Stdio::null());
        // A hidden console (not a detached process), so that console grandchildren inherit it.
        #[cfg(windows)]
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
        drop(command.spawn().map_err(|_| CockpitError::Failed)?);
        let started = Instant::now();
        while started.elapsed() < SERVER_WAIT {
            tokio::time::sleep(Duration::from_millis(250)).await;
            if self.server_running().await? {
                return Ok(());
            }
        }
        Err(CockpitError::Failed)
    }

    async fn workspaces(&self) -> Result<Vec<RawWorkspace>, CockpitError> {
        list(&self.json(&["workspace", "list"]).await?, "workspaces")
    }

    async fn raw_panes(&self, workspace: Option<&str>) -> Result<Vec<RawPane>, CockpitError> {
        let mut args = vec!["pane", "list"];
        if let Some(workspace) = workspace {
            args.extend(["--workspace", workspace]);
        }
        list(&self.json(&args).await?, "panes")
    }

    /// Reading never starts a server.
    pub async fn panes(&self) -> Result<Panes, CockpitError> {
        if !self.server_running().await? {
            return Ok(Panes {
                server_running: false,
                panes: Vec::new(),
            });
        }
        let workspaces = self.workspaces().await?;
        let panes = self
            .raw_panes(None)
            .await?
            .into_iter()
            .filter(|pane| valid_id(&pane.pane_id))
            .take(MAX_PANES)
            .map(|pane| Pane {
                workspace: workspaces
                    .iter()
                    .find(|ws| Some(&ws.workspace_id) == pane.workspace_id.as_ref())
                    .and_then(|ws| ws.label.clone())
                    .unwrap_or_default(),
                id: pane.pane_id,
                label: pane.label.unwrap_or_default(),
                agent_status: pane.agent_status.unwrap_or_default(),
            })
            .collect();
        Ok(Panes {
            server_running: true,
            panes,
        })
    }

    /// The most recent output of one pane, keeping the newest part when it is long.
    pub async fn read(&self, pane: &str) -> Result<String, CockpitError> {
        if !valid_id(pane) {
            return Err(CockpitError::Invalid);
        }
        let mut text = self
            .call(&[
                "pane",
                "read",
                pane,
                "--source",
                "recent-unwrapped",
                "--lines",
                READ_LINES,
            ])
            .await?;
        if text.len() > MAX_READ {
            let mut cut = text.len() - MAX_READ;
            while !text.is_char_boundary(cut) {
                cut += 1;
            }
            text.drain(..cut);
        }
        Ok(text)
    }

    /// Validate a job before anything is shown or started.
    pub fn check_job(label: &str, command: &str) -> Result<(), CockpitError> {
        if valid_label(label) && valid_command(command) {
            Ok(())
        } else {
            Err(CockpitError::Invalid)
        }
    }

    /// A one-off job in its own labelled pane of the `jobs` workspace, as `mco.cockpit.run` does it.
    /// A live label is refused, so two jobs never share a pane. Returns the new pane's id.
    pub async fn run_job(&self, label: &str, command: &str) -> Result<String, CockpitError> {
        Self::check_job(label, command)?;
        self.ensure_server().await?;
        if self
            .raw_panes(None)
            .await?
            .iter()
            .any(|pane| pane.label.as_deref() == Some(label))
        {
            return Err(CockpitError::LabelTaken);
        }
        let existing = self
            .workspaces()
            .await?
            .into_iter()
            .find(|ws| ws.label.as_deref() == Some(JOBS_WORKSPACE));
        let pane = match existing {
            None => {
                let created = self
                    .json(&[
                        "workspace",
                        "create",
                        "--label",
                        JOBS_WORKSPACE,
                        "--no-focus",
                    ])
                    .await?;
                id_at(&created, "/result/root_pane/pane_id")?
            }
            Some(workspace) => {
                if !valid_id(&workspace.workspace_id) {
                    return Err(CockpitError::Failed);
                }
                let panes = self.raw_panes(Some(&workspace.workspace_id)).await?;
                let last = panes
                    .last()
                    .filter(|pane| valid_id(&pane.pane_id))
                    .ok_or(CockpitError::Failed)?;
                // Alternate the split so a busy workspace stays a readable grid.
                let direction = if panes.len() % 2 == 1 {
                    "down"
                } else {
                    "right"
                };
                let split = self
                    .json(&[
                        "pane",
                        "split",
                        &last.pane_id,
                        "--direction",
                        direction,
                        "--no-focus",
                    ])
                    .await?;
                id_at(&split, "/result/pane/pane_id")?
            }
        };
        self.call(&["pane", "rename", &pane, label]).await?;
        self.call(&["pane", "run", &pane, command]).await?;
        Ok(pane)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_that_could_become_options_or_second_lines_are_refused() {
        assert!(Herdr::check_job("render-12", "python render.py --all").is_ok());
        for label in ["", "-x", " x", "x ", "a/b", "a\nb", &"a".repeat(65)] {
            assert_eq!(
                Herdr::check_job(label, "echo"),
                Err(CockpitError::Invalid),
                "{label:?}"
            );
        }
        for command in [
            "",
            "  ",
            "--help",
            "a\rb",
            "a\nb",
            "a\u{3}",
            "a\u{2028}b",
            "a\u{202e}b",
            &"a".repeat(4097),
        ] {
            assert_eq!(
                Herdr::check_job("job", command),
                Err(CockpitError::Invalid),
                "{command:?}"
            );
        }
        for id in ["", "--lines", "a b", "a/b"] {
            assert!(!valid_id(id), "{id:?}");
        }
        assert!(valid_id("w1:p2"));
    }
}
