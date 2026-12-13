//! One local session host per Windows logon and installed executable.
//! Verify BOTH peers before exchanging any terminal data. No TCP listener or bearer on disk.
#![allow(unsafe_code)]
use super::{Host, Reply, Request};
use std::{
    io,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::{ClientOptions, ServerOptions},
};
use windows_sys::Win32::{
    Foundation::HANDLE,
    Security::{GetTokenInformation, TokenStatistics, TOKEN_QUERY, TOKEN_STATISTICS},
    System::{
        Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId},
        Threading::*,
    },
};

fn identity(pid: u32) -> io::Result<(i64, String)> {
    // SAFETY: queried handles are owned until the last read. All buffers are sized in the API's units.
    unsafe {
        let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let process = OwnedHandle::from_raw_handle(raw);
        let mut path = [0u16; 32768];
        let mut count = path.len() as u32;
        let mut token = std::ptr::null_mut();
        if QueryFullProcessImageNameW(process.as_raw_handle(), 0, path.as_mut_ptr(), &mut count)
            == 0
            || OpenProcessToken(process.as_raw_handle(), TOKEN_QUERY, &mut token) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let token = OwnedHandle::from_raw_handle(token);
        let mut stats: TOKEN_STATISTICS = std::mem::zeroed();
        let mut size = 0;
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenStatistics,
            (&mut stats as *mut TOKEN_STATISTICS).cast(),
            std::mem::size_of_val(&stats) as u32,
            &mut size,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let id = stats.AuthenticationId;
        Ok((
            (i64::from(id.HighPart) << 32) | i64::from(id.LowPart),
            String::from_utf16_lossy(&path[..count as usize]),
        ))
    }
}
fn name() -> io::Result<String> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut h = DefaultHasher::new();
    identity(std::process::id())?.hash(&mut h);
    Ok(format!(
        r"\\.\pipe\BitCadence-workspace-v1-{:x}",
        h.finish()
    ))
}
fn verify(handle: HANDLE, server: bool) -> io::Result<()> {
    let mut pid = 0;
    // SAFETY: live pipe and writable DWORD.
    let ok = unsafe {
        if server {
            GetNamedPipeClientProcessId(handle, &mut pid)
        } else {
            GetNamedPipeServerProcessId(handle, &mut pid)
        }
    };
    if ok == 0 || identity(pid)? != identity(std::process::id())? {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}
async fn read<T: serde::de::DeserializeOwned>(
    pipe: &mut (impl AsyncReadExt + Unpin),
    max: usize,
) -> io::Result<T> {
    let n = pipe.read_u32().await? as usize;
    if n > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut bytes = vec![0; n];
    pipe.read_exact(&mut bytes).await?;
    Ok(serde_json::from_slice(&bytes)?)
}
async fn write(
    pipe: &mut (impl AsyncWriteExt + Unpin),
    data: impl serde::Serialize,
) -> io::Result<()> {
    let bytes = serde_json::to_vec(&data)?;
    pipe.write_u32(bytes.len() as u32).await?;
    pipe.write_all(&bytes).await
}
pub fn serve() -> io::Result<()> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            let name = name()?;
            let mut listener = ServerOptions::new()
                .reject_remote_clients(true)
                .first_pipe_instance(true)
                .create(&name)?;
            let host = Arc::new(Host::default());
            loop {
                match tokio::time::timeout(
                    Duration::from_secs(if cfg!(test) { 2 } else { 60 }),
                    listener.connect(),
                )
                .await
                {
                    Err(_) => {
                        if (cfg!(test) || host.idle()) && Arc::strong_count(&host) == 1 {
                            return Ok(());
                        }
                    }
                    Ok(result) => {
                        // Keep a pipe instance open across a disconnect or resource pressure.
                        // Exiting the host here would terminate every active job object.
                        let mut pipe = listener;
                        listener = loop {
                            match ServerOptions::new()
                                .reject_remote_clients(true)
                                .create(&name)
                            {
                                Ok(next) => break next,
                                Err(error) if host.idle() && Arc::strong_count(&host) == 1 => {
                                    return Err(error)
                                }
                                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
                            }
                        };
                        if result.is_err() {
                            continue;
                        }
                        if verify(pipe.as_raw_handle(), true).is_err() {
                            continue;
                        }
                        let owner = host.clone();
                        tokio::spawn(async move {
                            let Ok(Ok(request)) = tokio::time::timeout(
                                Duration::from_secs(3),
                                read::<Request>(&mut pipe, 65536),
                            )
                            .await
                            else {
                                return;
                            };
                            if let Ok(answer) =
                                tokio::task::spawn_blocking(move || owner.handle(request)).await
                            {
                                let _ = tokio::time::timeout(
                                    Duration::from_secs(4),
                                    write(&mut pipe, answer),
                                )
                                .await;
                            }
                        });
                    }
                }
            }
        })
}
pub async fn call(request: Request) -> Result<Reply, String> {
    tokio::time::timeout(Duration::from_secs(6), exchange(request))
        .await
        .map_err(|_| "Session host timed out. Refresh before retrying.")?
        .map_err(|_| "Cannot reach the session host. Refresh to reconnect.".to_owned())?
}
async fn exchange(request: Request) -> io::Result<Result<Reply, String>> {
    let name = name()?;
    let mut launched = false;
    loop {
        // SECURITY_IDENTIFICATION prevents a pipe impersonator acting with the GUI's token.
        match ClientOptions::new().security_qos_flags(0x10000).open(&name) {
            Ok(mut pipe) => {
                verify(pipe.as_raw_handle(), false)?;
                write(&mut pipe, &request).await?;
                return read(&mut pipe, 512 * 1024).await;
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                if matches!(request, Request::List) {
                    return Ok(Ok(Reply::Sessions(vec![])));
                }
                if !matches!(request, Request::Start { .. }) {
                    return Ok(Err("Session host ended".into()));
                }
                if !launched {
                    let mut command = std::process::Command::new(std::env::current_exe()?);
                    #[cfg(test)]
                    command.args(["--ignored", "--exact", "agents::tests::host_process"]);
                    #[cfg(not(test))]
                    command.arg("--workspace-host");
                    command
                        .creation_flags(CREATE_NO_WINDOW)
                        .stdin(std::process::Stdio::null())
                        .stdout(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .spawn()?;
                    launched = true;
                }
            }
            Err(e) if e.raw_os_error() == Some(231) => {}
            Err(e) => return Err(e),
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}
