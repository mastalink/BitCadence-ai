//! Machine IPC accepts closed operations and returns purpose-built projections.

use std::collections::HashMap;

use bcd_gateway::{AgentPresence, GatewayError, Presence, WorkerBoardState};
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

#[path = "provider_readings.rs"]
mod provider_readings;

#[derive(Clone, serde::Deserialize, Serialize)]
struct Limit {
    #[serde(default)]
    reported: bool,
    remaining: u8,
    reset: Option<u64>,
}

#[derive(Clone, Default, serde::Deserialize, Serialize)]
#[serde(default)]
struct Quota {
    remote: bool,
    total: Option<i32>,
    available: Option<i32>,
    next_permit: Option<i64>,
    checked: u64,
    weekly: Option<Limit>,
    five_hour: Option<Limit>,
    unavailable: bool,
}

// Only expose typed provider counters. Never pass CLI output or account data to the webview.
fn worker_quotas() -> HashMap<String, Quota> {
    let Some(home) = std::env::var_os("USERPROFILE") else {
        return HashMap::new();
    };
    let root = std::path::PathBuf::from(home)
        .join(".mco")
        .join("gemini-quota");
    [
        "agy-studio-5",
        "antigravity-beast",
        "agy-studio-6",
        "agy-studio-7",
        "agy-studio-8",
        "codex",
        "claude",
        "grok",
        "codex-mac",
        "antigravity-mac",
    ]
    .into_iter()
    .filter_map(|id| {
        let mut quota = [root.clone(), root.with_file_name("overture-quota")]
            .into_iter()
            .filter_map(|dir| {
                let path = dir.join(format!("{id}.json"));
                let metadata = std::fs::metadata(&path).ok()?;
                if !metadata.is_file() || metadata.len() > 4096 {
                    return None;
                }
                serde_json::from_slice::<Quota>(&std::fs::read(path).ok()?).ok()
            })
            .max_by_key(|q| q.checked)?;
        if id.ends_with("-mac") {
            quota.remote = true;
        }
        quota.weekly = quota.weekly.filter(|limit| limit.remaining <= 100);
        quota.five_hour = quota.five_hour.filter(|limit| limit.remaining <= 100);
        Some((id.to_owned(), quota))
    })
    .collect()
}

#[cfg(windows)]
pub(crate) fn dispatch_capacity(now: u64) -> HashMap<String, u8> {
    worker_quotas()
        .into_iter()
        .filter_map(|(key, q)| capacity(&q, now).map(|remaining| (key, remaining)))
        .collect()
}

#[cfg(windows)]
fn capacity(q: &Quota, now: u64) -> Option<u8> {
    let age = now.checked_sub(q.checked)?;
    if q.unavailable || q.checked == 0 {
        return None;
    }
    [q.five_hour.as_ref(), q.weekly.as_ref()]
        .into_iter()
        .flatten()
        .filter(|limit| limit.remaining <= 100 && limit.reset.is_none_or(|at| at > now))
        .filter(|limit| {
            age <= 900
                || (limit.remaining == 0
                    && limit
                        .reset
                        .is_some_and(|at| at.saturating_sub(q.checked) <= 8 * 86400))
        })
        .map(|limit| limit.remaining)
        .min()
}

#[cfg(all(windows, test))]
mod capacity_tests {
    use super::*;
    #[test]
    fn capacity_expires_and_respects_both_windows() {
        let mut q = Quota {
            checked: 100,
            five_hour: Some(Limit {
                reported: true,
                remaining: 87,
                reset: None,
            }),
            weekly: Some(Limit {
                reported: true,
                remaining: 0,
                reset: Some(200),
            }),
            ..Default::default()
        };
        assert_eq!(capacity(&q, 99), None);
        assert_eq!(capacity(&q, 101), Some(0));
        assert_eq!(capacity(&q, 200), Some(87));
        assert_eq!(capacity(&q, 1001), None);
        q.weekly.as_mut().unwrap().reset = Some(1200);
        assert_eq!(capacity(&q, 1001), Some(0));
        q.unavailable = true;
        assert_eq!(capacity(&q, 200), None);
    }
}

// Only the native, fixed Gemini quota reader can write these counters.
pub(crate) fn cache_gemini_meter(profile: &str, text: &str) {
    use time::{format_description::well_known::Rfc3339, OffsetDateTime};
    let id = match profile {
        "Gemini Beast" => "antigravity-beast",
        "Gemini Studio 5" => "agy-studio-5",
        "Gemini Studio 6" => "agy-studio-6",
        "Gemini Studio 7" => "agy-studio-7",
        "Gemini Studio 8" => "agy-studio-8",
        _ => return,
    };
    let read = |label: &str| {
        let (_, rest) = text.lines().find_map(|line| line.split_once(label))?;
        let mut fields = rest.split_whitespace();
        let remaining = fields
            .next()?
            .strip_suffix('%')?
            .parse::<u8>()
            .ok()
            .filter(|v| *v <= 100)?;
        let reset = fields
            .next()
            .and_then(|raw| OffsetDateTime::parse(raw, &Rfc3339).ok())
            .and_then(|at| u64::try_from(at.unix_timestamp()).ok());
        Some(Limit {
            remaining,
            reset,
            reported: false,
        })
    };
    let weekly = read("Weekly Limit Remaining");
    let five_hour = read("Five Hour Limit Remaining");
    if weekly.is_none()
        && five_hour.is_none()
        && !text
            .lines()
            .any(|line| line.trim_end().ends_with("disabled"))
    {
        return;
    }
    let checked = u64::try_from(OffsetDateTime::now_utc().unix_timestamp()).unwrap_or_default();
    let value = Quota {
        checked,
        weekly,
        five_hour,
        ..Quota::default()
    };
    save_sample(id, value);
}
#[cfg(windows)]
#[path = "quota_refresh.rs"]
mod quota_refresh;
#[cfg(windows)]
pub(crate) fn start_refresh(app: tauri::AppHandle) {
    quota_refresh::start(app)
}
fn save_sample(id: &str, value: Quota) {
    use std::sync::atomic::{AtomicU64, Ordering};
    let Some(home) = std::env::var_os("USERPROFILE") else {
        return;
    };
    let dir = std::path::PathBuf::from(home)
        .join(".mco")
        .join("overture-quota");
    let Ok(bytes) = serde_json::to_vec(&value) else {
        return;
    };
    if std::fs::create_dir_all(&dir).is_ok() {
        static NEXT_SAMPLE: AtomicU64 = AtomicU64::new(0);
        let tmp = dir.join(format!(
            ".{}-{}.tmp",
            std::process::id(),
            NEXT_SAMPLE.fetch_add(1, Ordering::Relaxed)
        ));
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(&tmp, dir.join(format!("{id}.json")));
        }
        let _ = std::fs::remove_file(&tmp);
    }
}

#[derive(Serialize)]
pub struct Overview {
    #[cfg(windows)]
    dispatch: Option<crate::dispatcher::DispatchView>,
    board_workers: Vec<String>,
    board_states: HashMap<String, WorkerBoardState>,
    quotas: HashMap<String, Quota>,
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
    let board_states = board
        .as_ref()
        .ok()
        .into_iter()
        .flatten()
        .map(|agent| (agent.instance_id.clone(), agent.state))
        .collect();
    let (board, board_error) = match board {
        Ok(agents) => (
            Some(
                agents
                    .into_iter()
                    .map(|agent| (agent.instance_id, agent.effective_status))
                    .collect::<HashMap<String, Presence>>(),
            ),
            None,
        ),
        Err(error) => (None, Some(error)),
    };
    let mut board_workers = board
        .iter()
        .flat_map(|map| map.iter())
        .filter(|(id, status)| !id.starts_with("desktop-") && matches!(status, Presence::Online))
        .map(|(id, _)| id.clone())
        .collect::<Vec<_>>();
    board_workers.sort();
    let mut quotas = worker_quotas();
    for (id, reading) in provider_readings::read().await {
        if quotas
            .get(&id)
            .is_none_or(|cached| cached.checked <= reading.checked)
        {
            quotas.insert(id, reading);
        }
    }
    #[cfg(windows)]
    let dispatch = if board_error.is_none() && crate::dispatcher::configured() {
        match clients.gateway() {
            Ok(gateway) => match gateway.jobs().await {
                Ok(visible) => {
                    tokio::task::spawn_blocking(move || crate::dispatcher::overview(visible))
                        .await
                        .ok()
                        .flatten()
                }
                Err(_) => None,
            },
            Err(_) => None,
        }
    } else {
        None
    };
    Ok(Overview {
        #[cfg(windows)]
        dispatch,
        board_workers,
        board_states,
        quotas,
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
