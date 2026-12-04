use super::Measurements;
use std::{
    collections::BTreeMap,
    io,
    mem::size_of,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::Manager;
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_NO_MORE_FILES, FILETIME, HANDLE, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    },
};

const SETTLE: Duration = Duration::from_secs(5);
const SAMPLE: Duration = Duration::from_millis(500);
const IDLE: Duration = Duration::from_secs(10);

pub fn run(
    app: &tauri::AppHandle,
    startup_to_paint_report_ms: f64,
) -> Result<serde_json::Value, String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Main window is missing")?;
    if !window.is_visible().map_err(|error| error.to_string())? {
        return Err("Main window was not visible at the start of the open interval".into());
    }
    let (open_rss_bytes, open_idle_cpu_percent) =
        sample_phase().map_err(|error| format!("Open: {error}"))?;

    let (send, receive) = mpsc::sync_channel(1);
    let main = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = send.send(main.hide());
        })
        .map_err(|error| error.to_string())?;
    receive
        .recv_timeout(Duration::from_secs(5))
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    if window.is_visible().map_err(|error| error.to_string())? {
        return Err("Main window remained visible after hide".into());
    }
    let (hidden_rss_bytes, hidden_idle_cpu_percent) =
        sample_phase().map_err(|error| format!("Hidden: {error}"))?;

    let measurements = Measurements {
        startup_to_paint_report_ms,
        idle_cpu_percent: open_idle_cpu_percent.max(hidden_idle_cpu_percent),
        hidden_rss_bytes,
        open_rss_bytes,
    };
    Ok(serde_json::json!({
        "ok": measurements.passed(),
        "measurements": measurements,
        "open_idle_cpu_percent": open_idle_cpu_percent,
        "hidden_idle_cpu_percent": hidden_idle_cpu_percent,
    }))
}

fn sample_phase() -> io::Result<(u64, f64)> {
    thread::sleep(SETTLE);
    let start = Instant::now();
    let first = process_usage()?;
    let mut peak = first.rss_bytes;
    loop {
        thread::sleep(SAMPLE);
        let current = process_usage()?;
        if first.cpu_ticks.keys().ne(current.cpu_ticks.keys()) {
            return Err(io::Error::other(
                "Desktop process tree changed during sampling",
            ));
        }
        peak = peak.max(current.rss_bytes);
        let elapsed = start.elapsed();
        if elapsed >= IDLE {
            let ticks: u64 = first
                .cpu_ticks
                .iter()
                .map(|(key, ticks)| current.cpu_ticks[key] - ticks)
                .sum();
            // Windows process times use 100 ns ticks. 100% is one fully occupied logical CPU.
            return Ok((peak, ticks as f64 / 100_000.0 / elapsed.as_secs_f64()));
        }
    }
}

struct Usage {
    rss_bytes: u64,
    cpu_ticks: BTreeMap<(u32, u64), u64>,
}

fn process_usage() -> io::Result<Usage> {
    let root = std::process::id();
    let mut parents = process_parents()?;
    parents.remove(&root);
    let mut ids = vec![root];
    let mut index = 0;
    while index < ids.len() {
        let parent = ids[index];
        parents.retain(|&pid, &mut owner| {
            if parent == owner {
                ids.push(pid);
            }
            parent != owner
        });
        index += 1;
    }

    let mut usage = Usage {
        rss_bytes: 0,
        cpu_ticks: BTreeMap::new(),
    };
    for pid in ids {
        let (created, cpu_ticks, rss_bytes) = counters(pid)?;
        usage.rss_bytes += rss_bytes;
        usage.cpu_ticks.insert((pid, created), cpu_ticks);
    }
    Ok(usage)
}

struct Handle(HANDLE);

impl Drop for Handle {
    #[allow(unsafe_code)]
    fn drop(&mut self) {
        // SAFETY: Handle owns one successful Win32 handle.
        unsafe { CloseHandle(self.0) };
    }
}

#[allow(unsafe_code)]
fn process_parents() -> io::Result<BTreeMap<u32, u32>> {
    // SAFETY: the process snapshot takes no pointers. Entry is initialized and carries its size.
    unsafe {
        let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let handle = Handle(handle);
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(handle.0, &mut entry) == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut parents = BTreeMap::new();
        loop {
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            if Process32NextW(handle.0, &mut entry) == 0 {
                let error = io::Error::last_os_error();
                return if error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32) {
                    Ok(parents)
                } else {
                    Err(error)
                };
            }
        }
    }
}

#[allow(unsafe_code)]
fn counters(pid: u32) -> io::Result<(u64, u64, u64)> {
    let ticks =
        |time: FILETIME| (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    // SAFETY: the process handle is checked before use and the output pointers refer to live,
    // correctly sized writable values.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let handle = Handle(handle);
        let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];
        if GetProcessTimes(handle.0, &mut created, &mut exited, &mut kernel, &mut user) == 0 {
            return Err(io::Error::last_os_error());
        }
        let size = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let mut memory = PROCESS_MEMORY_COUNTERS {
            cb: size,
            ..Default::default()
        };
        if K32GetProcessMemoryInfo(handle.0, &mut memory, size) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((
            ticks(created),
            ticks(kernel) + ticks(user),
            memory.WorkingSetSize as u64,
        ))
    }
}
