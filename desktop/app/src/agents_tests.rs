use super::*;

#[test]
fn bounded_replay_signals_loss_and_preserves_byte_offsets() {
    let mut buffer = Buffer::default();
    buffer.push(vec![b'a'; HISTORY + 17]);
    let Reply::Output {
        bytes,
        cursor,
        lost,
        ..
    } = buffer.page(0)
    else {
        panic!()
    };
    assert!(lost);
    assert_eq!(bytes.len(), 32768);
    assert_eq!(cursor, 32785);
    assert_eq!(buffer.bytes.len(), HISTORY);
    assert!(executable("cmd.exe").is_none());
    assert!(!valid_folder("relative"));
}

#[test]
#[ignore = "child process for the pipe test"]
fn host_process() {
    serve().unwrap();
}

async fn command(id: &str, data: &str, expected: &str) {
    pipe::call(Request::Write {
        id: id.into(),
        data: format!("{data}\r"),
    })
    .await
    .unwrap();
    let mut cursor = 0;
    let mut all = Vec::new();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while std::time::Instant::now() < deadline {
        let Reply::Output {
            bytes,
            cursor: next,
            ended,
            ..
        } = pipe::call(Request::Read {
            id: id.into(),
            cursor,
        })
        .await
        .unwrap()
        else {
            panic!()
        };
        cursor = next;
        assert!(!ended, "shell exited before command completed");
        all.extend(bytes);
        if String::from_utf8_lossy(&all).contains(expected) {
            return;
        }
    }
    panic!("missing result after receiving {} bytes", all.len())
}

#[tokio::test]
async fn real_sessions_reconnect_and_stop_independently() {
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    let folder = std::env::temp_dir().display().to_string();
    for id in [&a, &b, &a] {
        let reply = pipe::call(Request::Start {
            id: id.clone(),
            folder: folder.clone(),
            profile: "PowerShell".into(),
            exe: executable("PowerShell").unwrap(),
        })
        .await
        .unwrap();
        assert!(matches!(reply, Reply::Started(_)));
    }
    let Reply::Sessions(list) = pipe::call(Request::List).await.unwrap() else {
        panic!()
    };
    assert_eq!(list.iter().filter(|s| s.id == a || s.id == b).count(), 2);
    pipe::call(Request::Resize {
        id: a.clone(),
        columns: 90,
        rows: 24,
    })
    .await
    .unwrap();
    command(&a, "$x=12345; Write-Output ($x+1)", "12346").await;
    command(&b, "$x=56789; Write-Output ($x+1)", "56790").await;
    pipe::call(Request::Stop { id: a.clone() }).await.unwrap();
    command(&b, "Write-Output ($x+2)", "56791").await;
    pipe::call(Request::Stop { id: b.clone() }).await.unwrap();
    tokio::time::sleep(Duration::from_millis(650)).await;
    let Reply::Sessions(list) = pipe::call(Request::List).await.unwrap() else {
        panic!()
    };
    assert!(list
        .iter()
        .filter(|s| s.id == a || s.id == b)
        .all(|s| s.ended));
}

#[tokio::test]
#[ignore = "operator smoke on a Windows machine with the real CLIs installed"]
async fn installed_cli_paints() {
    for profile in ["Codex", "Claude"] {
        let id = Uuid::new_v4().to_string();
        let exe = executable(profile).unwrap();
        let folder = std::env::temp_dir().display().to_string();
        pipe::call(Request::Start {
            id: id.clone(),
            folder,
            profile: profile.into(),
            exe,
        })
        .await
        .unwrap();
        let mut count = 0;
        for _ in 0..15 {
            if let Reply::Output { bytes, .. } = pipe::call(Request::Read {
                id: id.clone(),
                cursor: count,
            })
            .await
            .unwrap()
            {
                count += bytes.len() as u64;
                if count > 64 {
                    break;
                }
            }
        }
        pipe::call(Request::Stop { id }).await.unwrap();
        println!("{profile}: {count} bytes received");
        assert!(count > 64)
    }
}

#[tokio::test]
async fn final_output_survives_shell_exit_and_replay() {
    let id = Uuid::new_v4().to_string();
    pipe::call(Request::Start {
        id: id.clone(),
        folder: std::env::temp_dir().display().to_string(),
        profile: "PowerShell".into(),
        exe: executable("PowerShell").unwrap(),
    })
    .await
    .unwrap();
    command(&id, "Write-Output (9050+1)", "9051").await;
    pipe::call(Request::Write {
        id: id.clone(),
        data: "Write-Output ('FINAL-' + (9050+2)); exit\r".into(),
    })
    .await
    .unwrap();
    for _ in 0..2 {
        let mut cursor = 0;
        let mut all = Vec::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            assert!(std::time::Instant::now() < deadline);
            let Reply::Output {
                bytes,
                cursor: next,
                ended,
                ..
            } = pipe::call(Request::Read {
                id: id.clone(),
                cursor,
            })
            .await
            .unwrap()
            else {
                panic!()
            };
            all.extend(bytes);
            cursor = next;
            if ended {
                break;
            }
        }
        assert!(String::from_utf8_lossy(&all).contains("FINAL-9052"));
    }
}
