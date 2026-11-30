//! Cockpit IPC: closed operations on the optional herdr host. The webview supplies a session number, a pane
//! id, keystrokes, or a job's label and command line; herdr's location stays native.

use bcd_cockpit::{CockpitError, Herdr, Panes, Terminals};
use serde::Serialize;
use tauri::{ipc::Response, AppHandle, Manager, State, WebviewWindow};
use tokio::sync::Mutex;

#[derive(Default)]
pub struct Cockpit {
    terminals: std::sync::Arc<Terminals>,
    job: Mutex<()>,
}

impl Cockpit {
    pub fn close_all(&self) {
        self.terminals.close_all();
    }
}

/// Looked up on every request, so installing or removing herdr needs no restart.
fn herdr(app: &AppHandle) -> Result<Herdr, CockpitError> {
    let home = app.path().home_dir().map_err(|_| CockpitError::Absent)?;
    Herdr::discover(&home)
}

/// Terminal calls block briefly, so they run off the async workers.
async fn blocking<T: Send + 'static>(
    cockpit: &Cockpit,
    work: impl FnOnce(&Terminals) -> Result<T, CockpitError> + Send + 'static,
) -> Result<T, CockpitError> {
    let terminals = cockpit.terminals.clone();
    tauri::async_runtime::spawn_blocking(move || work(&terminals))
        .await
        .map_err(|_| CockpitError::Failed)?
}

#[derive(Serialize)]
pub struct Availability {
    available: bool,
    session: Option<String>,
}

/// Only looks for files: nothing is started.
#[tauri::command]
pub async fn cockpit_status(app: AppHandle) -> Availability {
    let herdr = herdr(&app).ok().filter(|_| cfg!(windows));
    Availability {
        available: herdr.is_some(),
        session: herdr.map(|herdr| herdr.session().into()),
    }
}

#[tauri::command]
pub async fn cockpit_panes(app: AppHandle) -> Result<Panes, CockpitError> {
    herdr(&app)?.panes().await
}

#[tauri::command]
pub async fn cockpit_pane_read(app: AppHandle, pane_id: String) -> Result<String, CockpitError> {
    herdr(&app)?.read(&pane_id).await
}

#[derive(Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum JobOutcome {
    Started { pane_id: String },
    Cancelled,
}

/// The webview proposes a command; a person confirms it in a native dialog before it runs.
#[tauri::command]
pub async fn cockpit_run_job(
    window: WebviewWindow,
    cockpit: State<'_, Cockpit>,
    label: String,
    command: String,
) -> Result<JobOutcome, CockpitError> {
    let _guard = cockpit.job.try_lock().map_err(|_| CockpitError::Busy)?;
    Herdr::check_job(&label, &command)?;
    let app = window.app_handle().clone();
    herdr(&app)?;
    // A message box does not show an unlimited line, and unseen text must not run.
    if command.len() > MAX_CONFIRMED_COMMAND {
        return Err(CockpitError::Invalid);
    }
    if !confirm(window, &label, &command).await? {
        return Ok(JobOutcome::Cancelled);
    }
    // Resolve again: herdr or its configuration may have changed while the dialog was open.
    let pane_id = herdr(&app)?.run_job(&label, &command).await?;
    Ok(JobOutcome::Started { pane_id })
}

const MAX_CONFIRMED_COMMAND: usize = 1024;

#[cfg(windows)]
async fn confirm(window: WebviewWindow, label: &str, command: &str) -> Result<bool, CockpitError> {
    let message =
        format!("Run this command on this computer, in a new pane named \"{label}\"?\n\n{command}");
    let (send, receive) = tokio::sync::oneshot::channel();
    let parent = window.clone();
    window
        .run_on_main_thread(move || {
            let answer = parent
                .hwnd()
                .map_err(|_| CockpitError::Failed)
                .and_then(|handle| {
                    use windows_sys::Win32::UI::WindowsAndMessaging::{
                        MessageBoxW, IDNO, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
                    };

                    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
                    let message = wide(&message);
                    let title = wide("BitCadence Desktop");

                    // SAFETY: Tauri supplied the parent HWND and this closure runs on its
                    // UI thread. Both strings are NUL-terminated and live through the call.
                    #[allow(unsafe_code)]
                    let outcome = unsafe {
                        MessageBoxW(
                            handle.0.cast(),
                            message.as_ptr(),
                            title.as_ptr(),
                            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
                        )
                    };
                    match outcome {
                        IDYES => Ok(true),
                        IDNO => Ok(false),
                        _ => Err(CockpitError::Failed),
                    }
                });
            let _ = send.send(answer);
        })
        .map_err(|_| CockpitError::Failed)?;
    receive.await.map_err(|_| CockpitError::Failed)?
}

#[cfg(not(windows))]
async fn confirm(_: WebviewWindow, _: &str, _: &str) -> Result<bool, CockpitError> {
    Err(CockpitError::Unsupported)
}

/// Starts the headless server if needed, then the herdr terminal client in a windowless pseudo console.
#[tauri::command]
pub async fn cockpit_terminal_open(
    app: AppHandle,
    cockpit: State<'_, Cockpit>,
    columns: u16,
    rows: u16,
) -> Result<u32, CockpitError> {
    let herdr = herdr(&app)?;
    herdr.ensure_server().await?;
    blocking(&cockpit, move |terminals| {
        terminals.open(&herdr, columns, rows)
    })
    .await
}

/// Raw terminal bytes; empty when there was nothing new.
#[tauri::command]
pub async fn cockpit_terminal_read(
    cockpit: State<'_, Cockpit>,
    session: u32,
) -> Result<Response, CockpitError> {
    let data = blocking(&cockpit, move |terminals| terminals.read(session)).await?;
    Ok(Response::new(data))
}

#[tauri::command]
pub async fn cockpit_terminal_write(
    cockpit: State<'_, Cockpit>,
    session: u32,
    data: String,
) -> Result<(), CockpitError> {
    blocking(&cockpit, move |terminals| terminals.write(session, &data)).await
}

#[tauri::command]
pub async fn cockpit_terminal_resize(
    cockpit: State<'_, Cockpit>,
    session: u32,
    columns: u16,
    rows: u16,
) -> Result<(), CockpitError> {
    blocking(&cockpit, move |terminals| {
        terminals.resize(session, columns, rows)
    })
    .await
}

#[tauri::command]
pub async fn cockpit_terminal_close(
    cockpit: State<'_, Cockpit>,
    session: u32,
) -> Result<(), CockpitError> {
    blocking(&cockpit, move |terminals| {
        terminals.close(session);
        Ok(())
    })
    .await
}
