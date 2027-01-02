//! One process attached to a Windows pseudo console (ConPTY).
//!
//! `CreatePseudoConsole` runs the console host headless, and the child is attached to it, so neither the
//! child nor its console descendants get a window. The system API is called directly: no `conpty.dll` is
//! looked up. The child inherits no handles.
#![allow(unsafe_code)]

use std::{
    ffi::{c_void, OsStr},
    fs::File,
    io::{self, Read, Write},
    mem,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError},
        Arc, Mutex, PoisonError,
    },
    thread,
    time::Duration,
};

use windows_sys::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0},
    System::{
        Console::{ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON},
        Pipes::CreatePipe,
        Threading::{
            CreateProcessW, DeleteProcThreadAttributeList, InitializeProcThreadAttributeList,
            TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject,
            EXTENDED_STARTUPINFO_PRESENT, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
            STARTF_USESTDHANDLES, STARTF_USESHOWWINDOW, STARTUPINFOEXW,
        },
    },
};

use crate::CockpitError;

const CHUNK: usize = 16 * 1024;
const QUEUED_CHUNKS: usize = 64;
const MAX_READ: usize = 256 * 1024;
const READ_WAIT: Duration = Duration::from_millis(250);
/// Together under the two seconds allowed for leaving the view.
const CLOSE_GRACE_MS: u32 = 1200;
const KILL_WAIT_MS: u32 = 500;

struct Console(HPCON);

impl Drop for Console {
    fn drop(&mut self) {
        // SAFETY: the handle came from CreatePseudoConsole and is closed exactly once, here.
        unsafe { ClosePseudoConsole(self.0) }
    }
}

pub struct Pty {
    job: Mutex<Option<OwnedHandle>>,
    process: OwnedHandle,
    console: Mutex<Option<Console>>,
    input: Mutex<Option<File>>,
    output: Mutex<Receiver<Vec<u8>>>,
    closed: Arc<AtomicBool>,
}

fn pipe() -> Result<(OwnedHandle, OwnedHandle), CockpitError> {
    let (mut read, mut write): (HANDLE, HANDLE) = (ptr::null_mut(), ptr::null_mut());
    // SAFETY: both out-pointers are valid; on success we own both new handles.
    unsafe {
        if CreatePipe(&mut read, &mut write, ptr::null(), 0) == 0 {
            return Err(CockpitError::Failed);
        }
        Ok((
            OwnedHandle::from_raw_handle(read),
            OwnedHandle::from_raw_handle(write),
        ))
    }
}

fn coordinates(columns: u16, rows: u16) -> COORD {
    // Callers bound both well inside i16.
    COORD {
        X: columns as i16,
        Y: rows as i16,
    }
}

/// Quote one argument the way the C runtime splits a command line.
fn quote(line: &mut Vec<u16>, argument: &OsStr) {
    let mut backslashes = 0;
    line.push(u16::from(b'"'));
    for unit in argument.encode_wide() {
        if unit == u16::from(b'"') {
            line.extend(std::iter::repeat_n(u16::from(b'\\'), backslashes + 1));
        }
        backslashes = if unit == u16::from(b'\\') {
            backslashes + 1
        } else {
            0
        };
        line.push(unit);
    }
    line.extend(std::iter::repeat_n(u16::from(b'\\'), backslashes));
    line.push(u16::from(b'"'));
}

fn start(
    exe: &Path,
    args: &[&str],
    console: HPCON,
    folder: Option<&Path>,
    job: Option<&OwnedHandle>,
    meter: Option<u8>,
) -> Result<OwnedHandle, CockpitError> {
    let cwd = folder.map(|path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    });
    let application: Vec<u16> = exe.as_os_str().encode_wide().chain([0]).collect();
    let mut line = Vec::new();
    quote(&mut line, exe.as_os_str());
    for argument in args {
        line.push(u16::from(b' '));
        quote(&mut line, OsStr::new(argument));
    }
    line.push(0);

    // Meter tabs have a fixed executable and arguments and cannot start another process.
    let count = if meter.is_some() { 2 } else { 1 };
    let mut block = Vec::<u16>::new();
    if let Some(slot) = meter {
        let mut env = std::collections::BTreeMap::new();
        for (key, value) in std::env::vars_os() {
            let key = key.to_string_lossy().to_ascii_uppercase();
            if matches!(
                key.as_str(),
                "SYSTEMROOT"
                    | "WINDIR"
                    | "TEMP"
                    | "TMP"
                    | "PATH"
                    | "USERPROFILE"
                    | "HOME"
                    | "LOCALAPPDATA"
                    | "APPDATA"
                    | "USERNAME"
                    | "PROGRAMDATA"
                    | "SYSTEMDRIVE"
                    | "COMSPEC"
            ) {
                env.insert(key, value);
            }
        }
        env.insert("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "1".into());
        if slot != 0 {
            let home = Path::new(env.get("USERPROFILE").ok_or(CockpitError::Failed)?)
                .join(format!(".mco/agy-workers/homes/agy-studio-{slot}"));
            if !home.is_dir() {
                return Err(CockpitError::Failed);
            }
            env.insert("USERPROFILE".into(), home.clone().into_os_string());
            env.insert("HOME".into(), home.into_os_string());
            env.insert(
                "SSH_CONNECTION".into(),
                "127.0.0.1 50000 127.0.0.1 22".into(),
            );
            env.insert("SSH_CLIENT".into(), "127.0.0.1 50000 22".into());
        }
        for (key, value) in env {
            block.extend(
                key.encode_utf16()
                    .chain([61])
                    .chain(value.encode_wide())
                    .chain([0]),
            );
        }
        block.push(0);
    }
    let mut size = 0;
    // SAFETY: the documented sizing call; it writes only `size`.
    unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), count, 0, &mut size) };
    // usize elements give the opaque list pointer alignment.
    let mut attributes = vec![0_usize; size.div_ceil(mem::size_of::<usize>())];
    let list = attributes.as_mut_ptr().cast::<c_void>();
    // SAFETY: `list` has at least `size` bytes and outlives every use below.
    if unsafe { InitializeProcThreadAttributeList(list, count, 0, &mut size) } == 0 {
        return Err(CockpitError::Failed);
    }

    // SAFETY: all zeroes is a valid STARTUPINFOEXW and PROCESS_INFORMATION.
    let (mut startup, mut process): (STARTUPINFOEXW, PROCESS_INFORMATION) =
        unsafe { (mem::zeroed(), mem::zeroed()) };
    startup.StartupInfo.cb = mem::size_of::<STARTUPINFOEXW>() as u32;
    // Invalid standard handles keep the child from using ours when they are redirected.
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    // Unattended worker shells stay on ConPTY. Keep interactive workspaces unchanged.
    if args.starts_with(&["-NoLogo", "-NoProfile", "-NonInteractive"]) {
        startup.StartupInfo.dwFlags |= STARTF_USESHOWWINDOW;
        startup.StartupInfo.wShowWindow = 0; // SW_HIDE
    }
    startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
    startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
    startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
    startup.lpAttributeList = list;

    // SAFETY: the strings are NUL-terminated (the command line is mutable as required), the attribute value
    // is the pseudo console handle itself with its size, and the list is deleted once, after process creation.
    let created = unsafe {
        let attached = UpdateProcThreadAttribute(
            list,
            0,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
            console as *const c_void,
            mem::size_of::<HPCON>(),
            ptr::null_mut(),
            ptr::null(),
        ) != 0;
        let policy = 1u32;
        let restricted = meter.is_none()
            || UpdateProcThreadAttribute(
                list,
                0,
                0x2000e,
                (&policy as *const u32).cast(),
                mem::size_of::<u32>(),
                ptr::null_mut(),
                ptr::null(),
            ) != 0;
        let created = attached
            && restricted
            && CreateProcessW(
                application.as_ptr(),
                line.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                0,
                EXTENDED_STARTUPINFO_PRESENT
                    | if meter.is_some() { 0x400 } else { 0 }
                    | if job.is_some() {
                        windows_sys::Win32::System::Threading::CREATE_SUSPENDED
                    } else {
                        0
                    },
                if block.is_empty() {
                    ptr::null()
                } else {
                    block.as_ptr().cast()
                },
                cwd.as_ref().map_or(ptr::null(), |v| v.as_ptr()),
                &startup.StartupInfo,
                &mut process,
            ) != 0;
        DeleteProcThreadAttributeList(list);
        created
    };
    if !created {
        return Err(CockpitError::Failed);
    }
    // SAFETY: CreateProcessW succeeded, so we own both handles; the thread handle is closed at once.
    unsafe {
        let _thread = OwnedHandle::from_raw_handle(process.hThread);
        if let Some(job) = job {
            use windows_sys::Win32::System::{
                JobObjects::AssignProcessToJobObject, Threading::ResumeThread,
            };
            if AssignProcessToJobObject(job.as_raw_handle(), process.hProcess) == 0
                || ResumeThread(process.hThread) == u32::MAX
            {
                TerminateProcess(process.hProcess, 1);
                drop(OwnedHandle::from_raw_handle(process.hProcess));
                return Err(CockpitError::Failed);
            }
        }
        Ok(OwnedHandle::from_raw_handle(process.hProcess))
    }
}

/// Always drain the pipe: closing a pseudo console can wait for its output to be read.
fn pump(mut pipe: File, chunks: SyncSender<Vec<u8>>, closed: &AtomicBool) {
    let mut buffer = [0; CHUNK];
    loop {
        let count = match pipe.read(&mut buffer) {
            Ok(0) => return,
            Ok(count) => count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return,
        };
        let mut chunk = buffer[..count].to_vec();
        loop {
            match chunks.try_send(chunk) {
                Ok(()) | Err(TrySendError::Disconnected(_)) => break,
                // A slow view holds the program back rather than growing a queue.
                Err(TrySendError::Full(returned)) => {
                    // Preserve queued output on shutdown, but never block console teardown.
                    if closed.load(Ordering::Acquire) {
                        break;
                    }
                    chunk = returned;
                    thread::sleep(Duration::from_millis(5));
                }
            }
        }
    }
}

impl Pty {
    pub(crate) fn spawn(
        exe: &Path,
        args: &[&str],
        columns: u16,
        rows: u16,
    ) -> Result<Self, CockpitError> {
        Self::launch(exe, args, columns, rows, None, None)
    }

    /// Only workspace sessions get a private kill-on-close job. Herdr owns its own server.
    pub fn workspace(exe: &Path, folder: &Path) -> Result<Self, CockpitError> {
        Self::launch(exe, &[], 100, 30, Some(folder), None)
    }

    /// Non-interactive worker runner. Arguments are passed as separate values without a command string.
    pub fn worker(exe: &Path, script: &Path, worker: &str) -> Result<Self, CockpitError> {
        let path = script.to_str().ok_or(CockpitError::Failed)?;
        Self::launch(exe, &["-NoLogo","-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",path,worker],
            110, 32, Some(script.parent().ok_or(CockpitError::Failed)?), None)
    }

    pub fn gemini_usage(folder: &Path, slot: u8) -> Result<Self, CockpitError> {
        if !matches!(slot, 0 | 5..=8) {
            return Err(CockpitError::Failed);
        }
        let exe =
            std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or(CockpitError::Failed)?)
                .join("agy/bin/agy.exe");
        Self::launch(
            &exe,
            &["usage", "--json"],
            160,
            30,
            Some(folder),
            Some(slot),
        )
    }

    fn launch(
        exe: &Path,
        args: &[&str],
        columns: u16,
        rows: u16,
        folder: Option<&Path>,
        meter: Option<u8>,
    ) -> Result<Self, CockpitError> {
        use windows_sys::Win32::System::JobObjects::*;
        let job = if folder.is_some() {
            // SAFETY: unnamed, non-inheritable job, owned exactly once. The structure matches the specified class.
            unsafe {
                let raw = CreateJobObjectW(ptr::null(), ptr::null());
                if raw.is_null() {
                    return Err(CockpitError::Failed);
                }
                let handle = OwnedHandle::from_raw_handle(raw);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    raw,
                    JobObjectExtendedLimitInformation,
                    (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    mem::size_of_val(&info) as u32,
                ) == 0
                {
                    return Err(CockpitError::Failed);
                }
                Some(handle)
            }
        } else {
            None
        };
        let (console_input, input) = pipe()?;
        let (output, console_output) = pipe()?;
        let mut handle: HPCON = 0;
        // SAFETY: both pipe ends are live for the call, which duplicates what it keeps.
        let result = unsafe {
            CreatePseudoConsole(
                coordinates(columns, rows),
                console_input.as_raw_handle(),
                console_output.as_raw_handle(),
                0,
                &mut handle,
            )
        };
        if result < 0 {
            return Err(CockpitError::Failed);
        }
        let console = Console(handle);
        drop((console_input, console_output));

        // Drain from the start, so that a failed launch can close the console too.
        let closed = Arc::new(AtomicBool::new(false));
        let (send, receive) = mpsc::sync_channel(QUEUED_CHUNKS);
        let flag = closed.clone();
        thread::Builder::new()
            .name("cockpit-output".into())
            .spawn(move || pump(File::from(output), send, &flag))
            .map_err(|_| CockpitError::Failed)?;
        let process = match start(exe, args, console.0, folder, job.as_ref(), meter) {
            Ok(process) => process,
            Err(error) => {
                closed.store(true, Ordering::Release);
                return Err(error);
            }
        };
        Ok(Self {
            job: Mutex::new(job),
            process,
            console: Mutex::new(Some(console)),
            input: Mutex::new(Some(File::from(input))),
            output: Mutex::new(receive),
            closed,
        })
    }

    fn exited(&self, wait_ms: u32) -> bool {
        // SAFETY: we own the process handle for the life of `self`.
        unsafe { WaitForSingleObject(self.process.as_raw_handle(), wait_ms) == WAIT_OBJECT_0 }
    }

    pub fn read(&self) -> Result<Vec<u8>, CockpitError> {
        let output = self.output.try_lock().map_err(|_| CockpitError::Busy)?;
        if self.closed.load(Ordering::Acquire) {
            return Err(CockpitError::Closed);
        }
        let mut data = match output.recv_timeout(READ_WAIT) {
            Ok(data) => data,
            // The output pipe stays open after the program exits, so ask the process.
            Err(RecvTimeoutError::Timeout) if !self.exited(0) => return Ok(Vec::new()),
            Err(_) => return Err(CockpitError::Closed),
        };
        while data.len() < MAX_READ {
            match output.try_recv() {
                Ok(more) => data.extend(more),
                Err(_) => break,
            }
        }
        Ok(data)
    }

    pub fn write(&self, data: &[u8]) -> Result<(), CockpitError> {
        let mut input = self.input.try_lock().map_err(|_| CockpitError::Busy)?;
        input
            .as_mut()
            .ok_or(CockpitError::Closed)?
            .write_all(data)
            .map_err(|_| CockpitError::Closed)
    }

    pub fn resize(&self, columns: u16, rows: u16) -> Result<(), CockpitError> {
        let console = self.console.lock().unwrap_or_else(PoisonError::into_inner);
        let console = console.as_ref().ok_or(CockpitError::Closed)?;
        // SAFETY: the lock keeps the pseudo console open for the call.
        if unsafe { ResizePseudoConsole(console.0, coordinates(columns, rows)) } < 0 {
            return Err(CockpitError::Failed);
        }
        Ok(())
    }

    /// End the client and its console within two seconds. Safe to call more than once.
    pub fn close(&self) {
        // The thread that takes the console owns the grace period, even if the
        // reader sees EOF and calls close concurrently.
        let Some(console) = self
            .console
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
        else {
            return;
        };
        self.closed.store(true, Ordering::Release);
        // Closing tells every attached program to exit. Older Windows blocks here until they do,
        // so it runs aside while we hold the deadline.
        let closing = thread::spawn(move || drop(console));
        if !self.exited(CLOSE_GRACE_MS) {
            // SAFETY: we own the process handle. Only the client is ended, never the herdr server.
            unsafe { TerminateProcess(self.process.as_raw_handle(), 1) };
            self.exited(KILL_WAIT_MS);
        }
        // Dropping the private job kills descendants. Allow graceful exit first.
        self.job
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        // A write blocked on a full pipe fails once the console is gone; never wait for it here.
        if let Ok(mut input) = self.input.try_lock() {
            input.take();
        }
        drop(closing);
    }

    /// The workspace reader calls this once after close. Bound the wait even if
    /// a console fails to signal EOF. The sink retains only its replay window.
    pub fn drain_tail(&self, mut accept: impl FnMut(Vec<u8>)) {
        let output = self.output.lock().unwrap_or_else(PoisonError::into_inner);
        let deadline = std::time::Instant::now() + Duration::from_millis(1800);
        while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
            match output.recv_timeout(left) {
                Ok(bytes) => accept(bytes),
                Err(_) => break,
            }
        }
    }
}

impl Drop for Pty {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_are_quoted_for_the_c_runtime() {
        for (input, expected) in [
            ("plain", r#""plain""#),
            ("two words", r#""two words""#),
            (r#"say "hi""#, r#""say \"hi\"""#),
            (r"trailing\", r#""trailing\\""#),
        ] {
            let mut line = Vec::new();
            quote(&mut line, OsStr::new(input));
            assert_eq!(String::from_utf16(&line).unwrap(), expected);
        }
    }
}
