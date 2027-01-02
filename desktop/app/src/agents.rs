//! Closed launch profiles and a bounded in-memory replay buffer. No shell command IPC.
#[path = "workspace_changes.rs"]
pub mod changes;
#[path = "agent_pipe.rs"]
mod pipe;
use bcd_cockpit::Pty;
pub use pipe::serve;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};
use tauri::WebviewWindow;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Debug)]
enum Request {
    List,
    Start {
        id: String,
        profile: String,
        folder: String,
        exe: PathBuf,
    },
    Read {
        id: String,
        cursor: u64,
    },
    Write {
        id: String,
        data: String,
    },
    Resize {
        id: String,
        columns: u16,
        rows: u16,
    },
    Stop {
        id: String,
    },
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(untagged)]
pub enum Reply {
    Sessions(Vec<Info>),
    Started(Info),
    Output {
        bytes: Vec<u8>,
        cursor: u64,
        lost: bool,
        ended: bool,
    },
    Done,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Info {
    id: String,
    profile: String,
    folder: String,
    ended: bool,
}
#[derive(Default)]
struct Buffer {
    bytes: VecDeque<u8>,
    cursor: u64,
    ended: bool,
}
const HISTORY: usize = 512 * 1024;
impl Buffer {
    fn push(&mut self, bytes: Vec<u8>) {
        self.cursor += bytes.len() as u64;
        self.bytes.extend(bytes);
        self.bytes.drain(..self.bytes.len().saturating_sub(HISTORY));
    }
    fn page(&self, cursor: u64) -> Reply {
        let first = self.cursor - self.bytes.len() as u64;
        let start = cursor.clamp(first, self.cursor);
        let bytes: Vec<_> = self
            .bytes
            .iter()
            .skip((start - first) as usize)
            .take(32768)
            .copied()
            .collect();
        let next = start + bytes.len() as u64;
        Reply::Output {
            bytes,
            cursor: next,
            lost: start != cursor,
            ended: self.ended && next == self.cursor,
        }
    }
}
// Emit only Gemini counter rows, never account metadata or raw errors.
fn meter_lines(bytes: &[u8]) -> String {
    let mut state = 0;
    let mut clean = String::new();
    for c in String::from_utf8_lossy(bytes).chars() {
        match (state, c) {
            (0, '\x1b') => state = 1,
            (1, '[') => state = 2,
            (1, ']') => state = 3,
            (1, _) => state = 0,
            (2, '@'..='~') | (3, '\x07') | (3, '\x1b') => state = 0,
            (0, '\r' | '\n') => (),
            (0, _) => clean.push(c),
            _ => (),
        }
    }
    let raw = clean
        .replace("\\t", " ")
        .replace("\\n", " ")
        .replace("\\r", " ");
    let mut out = String::new();
    for name in ["Weekly Limit Remaining", "Five Hour Limit Remaining"] {
        if let Some((_, tail)) = raw.split_once(&format!("Gemini Models {name}")) {
            let mut fields = tail.split_whitespace();
            let pct = fields.next().unwrap_or("");
            if pct == "disabled" {
                out.push_str(&format!("{name}  disabled\r\n"));
            } else if pct
                .strip_suffix('%')
                .and_then(|x| x.parse::<u8>().ok())
                .is_some_and(|n| n <= 100)
            {
                let reset = fields.next().unwrap_or("").trim_end_matches(['"', ',']);
                let reset = if reset.len() <= 32
                    && reset
                        .chars()
                        .all(|x| x.is_ascii_digit() || "TZ:+-.".contains(x))
                {
                    reset
                } else {
                    ""
                };
                out.push_str(&format!("{name}  {pct}  {reset}\r\n"));
            }
        }
    }
    if out.is_empty() {
        out.push_str("No Gemini reading returned. Refresh to try again.\r\n");
    }
    out
}
struct Session {
    info: Info,
    pty: Pty,
    output: Mutex<Buffer>,
    ready: Condvar,
}
impl Session {
    fn drain(&self) {
        if self.info.profile.starts_with("Gemini ") {
            let lines = capture_meter(&self.pty);
            crate::machine::cache_gemini_meter(&self.info.profile, &lines);
            let mut buffer = self.output.lock().unwrap();
            buffer.push(lines.into_bytes());
            buffer.ended = true;
            self.ready.notify_all();
            return;
        }
        while let Ok(bytes) = self.pty.read() {
            if !bytes.is_empty() {
                self.output.lock().unwrap().push(bytes);
                self.ready.notify_all()
            }
        }
        self.pty.close();
        self.pty.drain_tail(|bytes| {
            self.output.lock().unwrap().push(bytes);
            self.ready.notify_all();
        });
        self.output.lock().unwrap().ended = true;
        self.ready.notify_all();
    }
    fn snapshot(&self) -> Info {
        Info {
            ended: self.output.lock().unwrap().ended,
            ..self.info.clone()
        }
    }
}
#[derive(Default)]
struct Host {
    sessions: Mutex<Vec<Arc<Session>>>,
}
impl Host {
    fn idle(&self) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .iter()
            .all(|s| s.snapshot().ended)
    }
    fn handle(&self, request: Request) -> Result<Reply, String> {
        let find = |id: &str| {
            self.sessions
                .lock()
                .unwrap()
                .iter()
                .find(|s| s.info.id == id)
                .cloned()
                .ok_or("Session ended")
        };
        match request {
            Request::List => Ok(Reply::Sessions(
                self.sessions
                    .lock()
                    .unwrap()
                    .iter()
                    .map(|s| s.snapshot())
                    .collect(),
            )),
            Request::Start {
                id,
                profile,
                folder,
                exe,
            } => {
                let mut sessions = self.sessions.lock().unwrap();
                let mut retry = None;
                if let Some((index, old)) = sessions.iter().enumerate().find(|(_, s)| s.info.id == id) {
                    if old.info.profile != profile || old.info.folder != folder {
                        return Err("Launch ID already used".into());
                    }
                    let prior = old.snapshot();
                    if !prior.ended || crate::dispatcher::worker(&profile).is_none() {
                        return Ok(Reply::Started(prior));
                    }
                    // The dispatcher has issued another attempt for this job. Retain
                    // its previous terminal until the replacement actually starts.
                    retry = Some(index);
                }
                let evict = if retry.is_some() {
                    retry
                } else if sessions.len() >= 12 {
                    let oldest = sessions
                        .iter()
                        .position(|s| s.snapshot().ended)
                        .ok_or("Twelve sessions are running. Stop one before starting another.")?;
                    Some(oldest)
                } else {
                    None
                };
                if executable(&profile).as_ref() != Some(&exe) || !valid_folder(&folder) {
                    return Err("Profile or project changed. Refresh and try again.".into());
                }
                let pty = match profile.as_str() {
                    "Gemini Beast" => Pty::gemini_usage(Path::new(&folder), 0),
                    id if id.starts_with("Gemini Studio ") => Pty::gemini_usage(
                        Path::new(&folder),
                        id[14..].parse().map_err(|_| "Unknown profile")?,
                    ),
                    _ if crate::dispatcher::worker(&profile).is_some() => {
                        let worker = crate::dispatcher::worker(&profile).unwrap();
                        let script = crate::dispatcher::runner().ok_or("Worker runner missing")?;
                        if script.parent() != Some(Path::new(&folder)) { return Err("Invalid worker directory".into()); }
                        Pty::worker(&exe, &script, worker)
                    }
                    _ => Pty::workspace(&exe, Path::new(&folder)),
                }
                .map_err(|_| {
                    "Could not open this agent. Check its installation and project folder."
                })?;
                let session = Arc::new(Session {
                    info: Info {
                        id,
                        profile,
                        folder,
                        ended: false,
                    },
                    pty,
                    output: Mutex::default(),
                    ready: Condvar::new(),
                });
                let worker = session.clone();
                std::thread::Builder::new()
                    .spawn(move || worker.drain())
                    .map_err(|_| "Cannot start terminal reader")?;
                // Failed launches must leave the previous session history intact.
                if let Some(oldest) = evict {
                    sessions.remove(oldest);
                }
                sessions.push(session.clone());
                Ok(Reply::Started(session.snapshot()))
            }
            Request::Read { id, cursor } => {
                let s = find(&id)?;
                let (buffer, _) = s
                    .ready
                    .wait_timeout_while(s.output.lock().unwrap(), Duration::from_millis(900), |b| {
                        !b.ended && b.cursor == cursor
                    })
                    .unwrap();
                Ok(buffer.page(cursor))
            }
            Request::Write { id, data } if !data.is_empty() && data.len() <= 32768 => find(&id)?
                .pty
                .write(data.as_bytes())
                .map(|_| Reply::Done)
                .map_err(|_| "Input failed".into()),
            Request::Resize { id, columns, rows }
                if (1..=500).contains(&columns) && (1..=300).contains(&rows) =>
            {
                find(&id)?
                    .pty
                    .resize(columns, rows)
                    .map(|_| Reply::Done)
                    .map_err(|_| "Resize failed".into())
            }
            Request::Stop { id } => {
                find(&id)?.pty.close();
                Ok(Reply::Done)
            }
            _ => Err("Invalid terminal request".into()),
        }
    }
}

const PROFILES: [&str; 9] = [
    "Codex",
    "Claude",
    "PowerShell",
    "Grok",
    "Gemini Beast",
    "Gemini Studio 5",
    "Gemini Studio 6",
    "Gemini Studio 7",
    "Gemini Studio 8",
];
pub(crate) fn executable(profile: &str) -> Option<PathBuf> {
    // Windows PowerShell 5.1 cannot initialize .NET from an extended-length application path.
    let path = resolve(profile)?;
    let text = path.to_str()?;
    let plain = text.strip_prefix(r"\\?\").unwrap_or(text);
    if plain.as_bytes().get(1) != Some(&b':') || plain.chars().any(char::is_control) {
        return None;
    }
    Some(PathBuf::from(plain))
}
fn resolve(profile: &str) -> Option<PathBuf> {
    if crate::dispatcher::worker(profile).is_some() {
        return resolve("PowerShell");
    }
    use std::env;
    let name = match profile {
        name if name.starts_with("Gemini ") && PROFILES.contains(&name) => {
            return PathBuf::from(env::var_os("LOCALAPPDATA")?)
                .join("agy/bin/agy.exe")
                .canonicalize()
                .ok()
        }
        "Grok" => {
            return PathBuf::from(env::var_os("USERPROFILE")?)
                .join(".grok/bin/grok.exe")
                .canonicalize()
                .ok()
        }
        "Codex" => "codex.exe",
        "Claude" => "claude.exe",
        "PowerShell" => {
            return PathBuf::from(env::var_os("SystemRoot")?)
                .join(r"System32\WindowsPowerShell\v1.0\powershell.exe")
                .canonicalize()
                .ok()
        }
        _ => return None,
    };
    let mut dirs: Vec<_> = env::split_paths(&env::var_os("PATH")?)
        .filter(|p| p.is_absolute())
        .collect();
    if let Some(home) = env::var_os("USERPROFILE") {
        dirs.push(PathBuf::from(home).join(".local/bin"))
    }
    for dir in dirs {
        let file = dir.join(name);
        if file.is_file() {
            return file.canonicalize().ok();
        }
        if profile == "Codex" {
            let npm=dir.join("node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe");
            if npm.is_file() {
                return npm.canonicalize().ok();
            }
        }
    }
    None
}
fn valid_folder(folder: &str) -> bool {
    folder.len() <= 512
        && folder.as_bytes().get(1) == Some(&b':')
        && !folder
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        && Path::new(folder).is_absolute()
        && Path::new(folder).is_dir()
}

#[tauri::command]
pub async fn agent_profiles() -> Vec<(&'static str, bool)> {
    PROFILES
        .into_iter()
        .map(|name| (name, executable(name).is_some()))
        .collect()
}
#[tauri::command]
pub async fn agent_folder(window: WebviewWindow) -> Result<Option<String>, String> {
    let parent = window.hwnd().map_err(|_| "Window unavailable")?.0 as isize;
    tauri::async_runtime::spawn_blocking(move || pick(parent))
        .await
        .map_err(|_| "Folder picker failed".to_owned())?
}
#[allow(unsafe_code)]
fn pick(parent: isize) -> Result<Option<String>, String> {
    use windows::Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::*,
        UI::Shell::*,
    };
    // SAFETY: initialize COM on the caller's blocking thread, release the dialog before uninitializing.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|_| "Cannot initialize folder picker")?;
        let result = (|| -> windows::core::Result<String> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(
                FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR,
            )?;
            dialog.Show(Some(HWND(parent as _)))?;
            let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let value = path.to_string();
            CoTaskMemFree(Some(path.0.cast()));
            Ok(value?)
        })();
        CoUninitialize();
        match result {
            Ok(s) if valid_folder(&s) => Ok(Some(s)),
            Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => Ok(None),
            _ => Err("Choose an accessible local project folder.".into()),
        }
    }
}
fn capture_meter(pty: &Pty) -> String {
    let mut capture = Vec::new();
    let until = std::time::Instant::now() + Duration::from_secs(30);
    while std::time::Instant::now() < until && capture.len() < 65536 {
        match pty.read() {
            Ok(bytes) => capture.extend(bytes),
            Err(_) => break,
        }
    }
    pty.close();
    pty.drain_tail(|chunk| capture.extend(chunk));
    meter_lines(&capture)
}

pub(crate) async fn check_runtime(clients: &crate::NativeClients) -> Result<(), String> {
    // Manual local terminals are usable on a standalone install. Respect a connected runtime stop.
    if let Ok(runtime) = &clients.runtime {
        use bcd_runtime_client::{RuntimeError, RuntimeState};
        match runtime.status().await {
            Ok(status)
                if status.stop_active
                    || status.maintenance
                    || matches!(
                        status.state,
                        RuntimeState::Maintenance | RuntimeState::Quiesced | RuntimeState::Stopping
                    ) =>
            {
                return Err("Launch paused. Check stop and maintenance controls in Machine.".into())
            }
            Ok(_) | Err(RuntimeError::Offline) => (),
            Err(_) => {
                return Err(
                    "Cannot verify runtime state. Check Machine before starting an agent.".into(),
                )
            }
        }
    }
    Ok(())
}

// Resolve only a completed read-only tab. No arbitrary commands, prompt input,
// launch confirmation, new session IDs or eviction of workspace history.
#[tauri::command]
pub async fn agent_meter(
    clients: tauri::State<'_, crate::NativeClients>,
    id: String,
) -> Result<String, String> {
    let Reply::Sessions(list) = pipe::call(Request::List).await? else {
        return Err("Cannot verify session".into());
    };
    let tab = list
        .iter()
        .find(|s| {
            s.id == id
                && s.ended
                && s.profile.starts_with("Gemini ")
                && PROFILES.contains(&s.profile.as_str())
        })
        .ok_or("Unavailable meter")?;
    let slot = match tab.profile.as_str() {
        "Gemini Beast" => 0,
        name => name[14..].parse::<u8>().map_err(|_| "Unknown meter")?,
    };
    let profile = tab.profile.clone();
    check_runtime(&clients).await?;
    // Limit concurrency per profile even if the view is detached and remounted.
    static BUSY: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    use std::sync::atomic::Ordering;
    let bit = 1usize << slot;
    if BUSY.fetch_or(bit, Ordering::AcqRel) & bit != 0 {
        return Err("Already checking".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            let folder = PathBuf::from(
                std::env::var_os("LOCALAPPDATA").ok_or("Missing application folder")?,
            )
            .join("agy/bin");
            let pty =
                Pty::gemini_usage(&folder, slot).map_err(|_| "Meter unavailable".to_string())?;
            let lines = capture_meter(&pty);
            crate::machine::cache_gemini_meter(&profile, &lines);
            Ok(lines)
        })();
        BUSY.fetch_and(!bit, Ordering::Release);
        result
    })
    .await
    .map_err(|_| "Meter unavailable".to_string())?
}

#[tauri::command]
pub async fn agent_start(
    window: WebviewWindow,
    clients: tauri::State<'_, crate::NativeClients>,
    id: String,
    profile: String,
    folder: String,
) -> Result<Option<Reply>, String> {
    if !PROFILES.contains(&profile.as_str()) { return Err("Unknown interactive profile".into()); }
    // The meter has no shell, project access, editable command or child processes.
    let meter = profile.starts_with("Gemini ") && PROFILES.contains(&profile.as_str());
    let folder = if meter {
        std::env::var("LOCALAPPDATA").map_err(|_| "Missing application folder")? + r"\agy\bin"
    } else {
        folder
    };
    if Uuid::parse_str(&id).is_err() || !valid_folder(&folder) {
        return Err("Choose an accessible project folder.".into());
    }
    let exe = executable(&profile).ok_or("Agent unavailable. Check its installation.")?;
    let message=format!("Start {profile} in this trusted project?\n\n{folder}\n\nProgram: {}\n\nThe agent can access your files and will keep running when the window closes.",exe.display());
    if !meter
        && !crate::confirm::confirm(window, message)
            .await
            .map_err(|_| "Confirmation failed")?
    {
        return Ok(None);
    }
    check_runtime(&clients).await?;
    pipe::call(Request::Start {
        id,
        profile,
        folder,
        exe,
    })
    .await
    .map(Some)
}
pub async fn ended_worker(id: &str, worker: &str) -> bool {
    let Ok(Reply::Sessions(list)) = pipe::call(Request::List).await else { return false };
    let profile = format!("Worker - {worker}");
    list.iter().any(|s| s.id == id && s.profile == profile && s.ended)
        && !list.iter().any(|s| s.profile == profile && !s.ended)
}

pub async fn dispatch(id: &str, worker: &str, limit: u8) -> Result<bool,String> {
    let profile = format!("Worker - {worker}");
    let exe = executable(&profile).ok_or("Worker unavailable")?;
    let folder = crate::dispatcher::runner().and_then(|p| p.parent()?.to_str().map(String::from)).ok_or("Runner missing")?;
    let Reply::Sessions(sessions) = pipe::call(Request::List).await? else {return Err("No session list".into())};
    let active: Vec<_> = sessions.iter().filter(|s| !s.ended)
        .filter_map(|s| crate::dispatcher::worker(&s.profile)).collect();
    if !crate::dispatcher::admit(&active, worker, limit).await {return Ok(false)}
    let request = Request::Start {id:id.into(),profile,folder,exe};
    Ok(matches!(pipe::call(request).await?,Reply::Started(_)))
}

#[tauri::command]
pub async fn agent_sessions() -> Result<Reply, String> {
    pipe::call(Request::List).await
}
#[tauri::command]
pub async fn agent_read(id: String, cursor: u64) -> Result<Reply, String> {
    pipe::call(Request::Read { id, cursor }).await
}
#[tauri::command]
pub async fn agent_write(id: String, data: String) -> Result<Reply, String> {
    pipe::call(Request::Write { id, data }).await
}
#[tauri::command]
pub async fn agent_resize(id: String, columns: u16, rows: u16) -> Result<Reply, String> {
    pipe::call(Request::Resize { id, columns, rows }).await
}
#[tauri::command]
pub async fn agent_stop(window: WebviewWindow, id: String) -> Result<Reply, String> {
    let Reply::Sessions(sessions) = pipe::call(Request::List).await? else {
        return Err("Cannot verify session".into());
    };
    let info = sessions
        .iter()
        .find(|s| s.id == id)
        .ok_or("Session ended")?;
    if crate::confirm::confirm(
        window,
        format!(
            "Stop {} in {} and its child processes?\n\nSession {}\nUnsaved work may be lost.",
            info.profile, info.folder, id
        ),
    )
    .await
    .map_err(|_| "Confirmation failed")?
    {
        pipe::call(Request::Stop { id }).await?;
    }
    Ok(Reply::Done)
}

#[cfg(test)]
#[path = "agents_tests.rs"]
mod tests;
