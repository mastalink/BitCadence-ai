//! Machine IPC accepts closed operations and returns purpose-built projections.

use std::collections::HashMap;

use bcd_gateway::{AgentPresence, GatewayError, Presence};
use bcd_runtime_client::{Action, LogEntry, RuntimeError, RuntimeState, RuntimeStatus, Worker};
use serde::Serialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::{inventory, NativeClients};

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum BoardPresence {
    Online,
    Offline,
    Disabled,
    Unregistered,
    Unknown,
    NotApplicable,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Divergence {
    ProcessOnly,
    BoardOnly,
}

#[derive(Serialize)]
struct WorkerStatus {
    #[serde(flatten)]
    process: Worker,
    board: BoardPresence,
    divergence: Option<Divergence>,
}

fn compare(worker: Worker, board: Option<&HashMap<String, Presence>>) -> WorkerStatus {
    let presence = match (
        worker
            .instance
            .as_ref()
            .filter(|_| worker.role != "runtime"),
        board,
    ) {
        (None, _) => BoardPresence::NotApplicable,
        (Some(_), None) => BoardPresence::Unknown,
        (Some(instance), Some(board)) => match board.get(instance) {
            Some(Presence::Online) => BoardPresence::Online,
            Some(Presence::Offline) => BoardPresence::Offline,
            Some(Presence::Disabled) => BoardPresence::Disabled,
            Some(Presence::Unknown) => BoardPresence::Unknown,
            None => BoardPresence::Unregistered,
        },
    };
    // Cockpit processes run outside the supervisor. Poll workers can also
    // exit between jobs while their board heartbeat is still current.
    let divergence = match (&presence, worker.pid.is_some(), worker.mode.as_str()) {
        (BoardPresence::Online, false, mode) if !matches!(mode, "pane" | "poll") => {
            Some(Divergence::BoardOnly)
        }
        (
            BoardPresence::Offline | BoardPresence::Disabled | BoardPresence::Unregistered,
            true,
            _,
        ) => Some(Divergence::ProcessOnly),
        _ => None,
    };
    WorkerStatus {
        process: worker,
        board: presence,
        divergence,
    }
}

#[derive(Serialize)]
pub struct Overview {
    runtime: Result<RuntimeStatus, RuntimeError>,
    last_terminal_state: Option<RuntimeState>,
    workers: Result<Vec<WorkerStatus>, RuntimeError>,
    board_error: Option<GatewayError>,
    logs: Result<Vec<LogEntry>, RuntimeError>,
}

async fn presence(clients: &NativeClients) -> Result<Vec<AgentPresence>, GatewayError> {
    clients
        .gateway
        .as_ref()
        .map_err(|error| *error)?
        .presence()
        .await
}

#[tauri::command]
pub async fn machine_overview(clients: State<'_, NativeClients>) -> Result<Overview, RuntimeError> {
    let client = clients.runtime.as_ref().map_err(|error| *error)?;
    let (runtime, workers, logs, board) = tokio::join!(
        client.status(),
        client.workers(),
        client.logs(),
        presence(&clients)
    );
    let last_terminal_state = runtime
        .is_err()
        .then(|| client.last_terminal_state())
        .flatten();
    let (board, board_error) = match board {
        Ok(agents) => (
            Some(
                agents
                    .into_iter()
                    .map(|agent| (agent.instance_id, agent.effective_status))
                    .collect(),
            ),
            None,
        ),
        Err(error) => (None, Some(error)),
    };
    Ok(Overview {
        runtime,
        last_terminal_state,
        board_error,
        logs,
        workers: workers.map(|workers| {
            workers
                .into_iter()
                .map(|worker| compare(worker, board.as_ref()))
                .collect()
        }),
    })
}

#[derive(Serialize)]
pub struct Inventory {
    nodes: Result<Vec<inventory::Node>, inventory::InventoryError>,
    tasks: Result<Vec<inventory::ScheduledTask>, inventory::InventoryError>,
}

#[tauri::command]
pub async fn machine_inventory(app: AppHandle) -> Inventory {
    let nodes = app
        .path()
        .home_dir()
        .map_err(|_| inventory::InventoryError::Unavailable)
        .and_then(|home| inventory::nodes(&home.join(".mco")));
    Inventory {
        nodes,
        tasks: inventory::scheduled_tasks().await,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ControlOutcome {
    Applied,
    Cancelled,
}

#[tauri::command]
pub async fn machine_control(
    window: WebviewWindow,
    clients: State<'_, NativeClients>,
    action: Action,
) -> Result<ControlOutcome, RuntimeError> {
    let _guard = clients
        .machine_control
        .try_lock()
        .map_err(|_| RuntimeError::Rejected)?;
    let client = clients.runtime.as_ref().map_err(|error| *error)?;
    client.enforce_available(action).await?;
    if !confirm(window, action).await? {
        return Ok(ControlOutcome::Cancelled);
    }
    // Recheck after the dialog. A runtime that shut down or changed state
    // while the dialog was open must not receive the action.
    client.control(action).await?;
    Ok(ControlOutcome::Applied)
}

#[cfg(windows)]
async fn confirm(window: WebviewWindow, action: Action) -> Result<bool, RuntimeError> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let parent = window.clone();
    window.run_on_main_thread(move || {
        let answer = parent.hwnd().map_err(|_| RuntimeError::Rejected).and_then(|handle| {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                MessageBoxW, IDNO, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
            };

            let message = match action {
                Action::Stop => "Stop the runtime on this computer? Workers and services will shut down.",
                Action::EnterMaintenance => "Enter maintenance on this computer? Workers and schedules will pause.",
                Action::LeaveMaintenance => "Leave maintenance on this computer? Workers and schedules can resume.",
            };
            let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
            let message = wide(message);
            let title = wide("BitCadence Desktop");

            // SAFETY: Tauri supplied the parent HWND and this closure runs on its
            // UI thread. Both strings are NUL-terminated and live through the call.
            #[allow(unsafe_code)]
            let outcome = unsafe {
                MessageBoxW(handle.0.cast(), message.as_ptr(), title.as_ptr(), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2)
            };
            match outcome {
                IDYES => Ok(true),
                IDNO => Ok(false),
                _ => Err(RuntimeError::Rejected),
            }
        });
        let _ = send.send(answer);
    }).map_err(|_| RuntimeError::Rejected)?;
    receive.await.map_err(|_| RuntimeError::Rejected)?
}

#[cfg(not(windows))]
async fn confirm(_: WebviewWindow, _: Action) -> Result<bool, RuntimeError> {
    Err(RuntimeError::Rejected)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn worker(pid: Option<u32>, mode: &str) -> Worker {
        serde_json::from_value(serde_json::json!({
            "name": "primary-worker", "role": "worker", "instance": "primary-worker",
            "mode": mode, "state": "running", "pid": pid, "restarts": 0
        }))
        .unwrap()
    }

    #[test]
    fn comparison_reports_both_directions_without_guessing_when_the_board_is_unavailable() {
        let online = HashMap::from([("primary-worker".into(), Presence::Online)]);
        let offline = HashMap::from([("primary-worker".into(), Presence::Offline)]);
        let unmatched = HashMap::from([("sibling-worker".into(), Presence::Online)]);
        assert_eq!(
            compare(worker(None, "daemon"), Some(&online)).divergence,
            Some(Divergence::BoardOnly)
        );
        assert_eq!(
            compare(worker(Some(123), "daemon"), Some(&offline)).divergence,
            Some(Divergence::ProcessOnly)
        );
        assert_eq!(
            compare(worker(Some(123), "daemon"), Some(&unmatched)).board,
            BoardPresence::Unregistered
        );
        assert_eq!(
            compare(worker(None, "pane"), Some(&online)).divergence,
            None
        );
        let unknown = compare(worker(Some(123), "daemon"), None);
        assert_eq!(unknown.divergence, None);
        assert_eq!(unknown.board, BoardPresence::Unknown);
    }
}
