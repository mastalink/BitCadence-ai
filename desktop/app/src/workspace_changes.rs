//! An explicit snapshot for the selected session. The renderer supplies no paths or Git arguments.
use super::{pipe, Reply, Request};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

#[derive(Debug, Serialize)]
pub struct Changes {
    branch: String,
    files: Vec<(String, String)>,
    truncated: bool,
}
const CAP: u64 = 256 * 1024;
const LIMIT: usize = 200;

fn parse(bytes: &[u8]) -> Result<Changes, String> {
    let mut records = bytes.split(|b| *b == 0);
    let header = records
        .next()
        .and_then(|line| line.strip_prefix(b"## "))
        .ok_or("Cannot read the Git branch.")?;
    let branch = String::from_utf8_lossy(header).into_owned();
    let mut files = Vec::new();
    let mut truncated = false;
    for line in records.filter(|line| !line.is_empty()) {
        if files.len() == LIMIT {
            truncated = true;
            break;
        }
        if line.len() < 4 || line[2] != b' ' {
            return Err("Unexpected Git file status.".into());
        }
        files.push((
            String::from_utf8_lossy(&line[..2]).into_owned(),
            String::from_utf8_lossy(&line[3..]).into_owned(),
        ));
    }
    Ok(Changes {
        branch,
        files,
        truncated,
    })
}

fn git() -> Option<PathBuf> {
    ["ProgramW6432", "ProgramFiles", "LOCALAPPDATA"]
        .iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .filter(|root| root.is_absolute())
        .flat_map(|root| {
            [
                root.join(r"Git\cmd\git.exe"),
                root.join(r"Programs\Git\cmd\git.exe"),
            ]
        })
        .find(|file| file.is_file())
}

async fn snapshot(folder: &Path) -> Result<Changes, String> {
    let exe = git().ok_or(
        "Git for Windows was not found. Install it in its standard location to review changes.",
    )?;
    // Only review a selected repository root, never a parent repository.
    if !folder.join(".git").exists() {
        return Err("Open the root folder of a Git repository to see changes.".into());
    }
    let mut cmd = Command::new(exe);
    for (name, _) in std::env::vars_os() {
        if name
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            cmd.env_remove(name);
        }
    }
    let mut child = cmd
        .current_dir(folder)
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--branch",
            "--no-renames",
            "--ignore-submodules=all",
            "--untracked-files=normal",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "Git could not start.")?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .ok_or("Git output unavailable.")?
        .take(CAP + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| "Git read failed.")?;
    if bytes.len() as u64 > CAP {
        return Err(
            "Too many changes to display safely. Narrow the working tree and refresh.".into(),
        );
    }
    if !child.wait().await.is_ok_and(|status| status.success()) {
        return Err(
            "Git could not read this repository. Check its ownership and permissions.".into(),
        );
    }
    parse(&bytes)
}

#[tauri::command]
pub async fn agent_changes(id: String) -> Result<Changes, String> {
    let Reply::Sessions(list) = pipe::call(Request::List).await? else {
        return Err("Session list unavailable.".into());
    };
    let session = list
        .iter()
        .find(|s| s.id == id)
        .ok_or("This session is no longer available.")?;
    timeout(Duration::from_secs(6), snapshot(Path::new(&session.folder)))
        .await
        .map_err(|_| "Git timed out. Refresh to try again.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn statuses_keep_index_worktree_and_unusual_names() {
        let view = parse(b"## main...origin/main\0MM a b\0?? new\nfile\0 D missing\0").unwrap();
        assert_eq!(view.branch, "main...origin/main");
        assert_eq!(view.files[1], ("??".into(), "new\nfile".into()));
        assert_eq!(view.files[2].0, " D");
        assert!(parse(b"## test\0M\0").is_err());
        let many = format!("## main\0{}", "?? name\0".repeat(201));
        assert!(parse(many.as_bytes()).unwrap().truncated);
    }
    #[tokio::test]
    async fn temporary_repo_shows_staged_and_untracked_changes() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        assert!(snapshot(&dir).await.is_err());
        let git = git().unwrap();
        assert!(Command::new(&git)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .current_dir(&dir)
            .args(["init", "-q"])
            .status()
            .await
            .unwrap()
            .success());
        std::fs::write(dir.join("first.txt"), "test").unwrap();
        std::fs::write(dir.join("second.txt"), "test").unwrap();
        assert!(Command::new(&git)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .current_dir(&dir)
            .args(["add", "first.txt"])
            .status()
            .await
            .unwrap()
            .success());
        let view = snapshot(&dir).await.unwrap();
        assert_eq!(
            view.files,
            vec![
                ("A ".into(), "first.txt".into()),
                ("??".into(), "second.txt".into())
            ]
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
