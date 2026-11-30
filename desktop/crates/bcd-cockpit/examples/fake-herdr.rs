//! A stand-in for herdr in tests: the few CLI answers the desktop reads, and a "terminal client" that starts
//! a console grandchild. State lives beside the executable, so tests run a private copy. Not herdr.
//! Every long-running mode ends by itself.

use std::{
    env, fs,
    io::{BufRead, Write},
    path::PathBuf,
    process::{self, Command},
    thread,
    time::Duration,
};

const LIFETIME: Duration = Duration::from_secs(180);
const SERVER_LIFETIME: Duration = Duration::from_secs(8);

fn beside(name: &str) -> PathBuf {
    env::current_exe().expect("own path").with_file_name(name)
}

fn record(name: &str, line: &str) {
    let file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(beside(name));
    if let Ok(mut file) = file {
        let _ = file.write_all(format!("{line}\n").as_bytes());
    }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args == ["--grandchild"] {
        record("pids.log", &format!("grandchild {}", process::id()));
        thread::sleep(LIFETIME);
        return;
    }
    let rest: Vec<&str> = args.iter().skip(2).map(String::as_str).collect();
    if !rest.is_empty() {
        record("calls.log", &rest.join("\t"));
    }
    match rest.as_slice() {
        [] => {
            thread::spawn(|| {
                thread::sleep(LIFETIME);
                process::exit(3);
            });
            record("pids.log", &format!("client {}", process::id()));
            let mut child = Command::new(env::current_exe().expect("own path"))
                .arg("--grandchild")
                .spawn()
                .expect("grandchild");
            println!("fake-herdr client ready");
            for line in std::io::stdin().lock().lines() {
                let Ok(line) = line else { break };
                if line == "exit" {
                    let _ = child.kill();
                    break;
                }
                println!("echo:{line}");
            }
            let _ = child.wait();
        }
        ["server"] => {
            record("pids.log", &format!("server {}", process::id()));
            fs::write(beside("server.up"), "up").expect("marker");
            thread::sleep(SERVER_LIFETIME);
            let _ = fs::remove_file(beside("server.up"));
        }
        ["status", "server"] => {
            let up = beside("server.up").exists();
            println!("status: {}", if up { "running" } else { "not running" });
        }
        ["workspace", "list"] => {
            let jobs = if beside("jobs.up").exists() {
                r#"{"workspace_id":"w1","label":"jobs"}"#
            } else {
                ""
            };
            println!(r#"{{"result":{{"workspaces":[{jobs}]}}}}"#);
        }
        ["workspace", "create", ..] => {
            fs::write(beside("jobs.up"), "up").expect("marker");
            println!(
                r#"{{"result":{{"workspace":{{"workspace_id":"w1"}},"root_pane":{{"pane_id":"w1:p1"}}}}}}"#
            );
        }
        ["pane", "list", ..] => {
            let pane = if beside("jobs.up").exists() {
                r#"{"pane_id":"w1:p1","label":"first","workspace_id":"w1","agent_status":"idle"}"#
            } else {
                ""
            };
            println!(r#"{{"result":{{"panes":[{pane}]}}}}"#);
        }
        ["pane", "split", ..] => println!(r#"{{"result":{{"pane":{{"pane_id":"w1:p2"}}}}}}"#),
        ["pane", "read", ..] => println!("recent pane output"),
        ["pane", "rename" | "run", ..] => {}
        _ => process::exit(2),
    }
}
