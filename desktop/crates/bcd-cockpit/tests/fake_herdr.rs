//! The crate against a stand-in herdr executable (examples/fake-herdr.rs).
#![cfg(windows)]

use std::{
    fs,
    path::Path,
    time::{Duration, Instant},
};

use bcd_cockpit::{CockpitError, Herdr, Terminals};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, IsWindowVisible},
};

/// A private copy, found through the cockpit.toml of a temporary home.
fn fake(home: &Path) -> Herdr {
    // The runner's own BITCADENCE_HERDR, if any, would win over the temporary config.
    assert!(
        std::env::var_os("BITCADENCE_HERDR").is_none(),
        "unset BITCADENCE_HERDR for tests"
    );
    let test = std::env::current_exe().unwrap();
    let built = test
        .parent()
        .and_then(Path::parent)
        .unwrap()
        .join("examples/fake-herdr.exe");
    let exe = home.join("herdr.exe");
    fs::copy(built, &exe).expect("cargo test builds the fake-herdr example");
    fs::create_dir_all(home.join(".mco")).unwrap();
    fs::write(
        home.join(".mco/cockpit.toml"),
        format!("herdr = '{}'\n", exe.display()),
    )
    .unwrap();
    Herdr::discover(home).unwrap()
}

fn calls(home: &Path) -> Vec<String> {
    fs::read_to_string(home.join("calls.log"))
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}

#[test]
fn panes_are_listed_and_read_and_a_job_gets_its_own_pane() {
    let temporary = tempfile::tempdir().unwrap();
    let home = temporary.path();
    let herdr = fake(home);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let idle = herdr.panes().await.unwrap();
        assert!(!idle.server_running && idle.panes.is_empty());
        assert_eq!(
            calls(home),
            ["status\tserver"],
            "listing must not start a server"
        );

        assert_eq!(herdr.run_job("first", "echo one").await.unwrap(), "w1:p1");
        let live = herdr.panes().await.unwrap();
        assert_eq!(live.panes.len(), 1);
        assert_eq!(live.panes[0].workspace, "jobs");
        assert_eq!(
            herdr.run_job("first", "echo again").await,
            Err(CockpitError::LabelTaken)
        );
        assert_eq!(herdr.run_job("second", "echo two").await.unwrap(), "w1:p2");
        assert_eq!(
            herdr.read("w1:p1").await.unwrap().trim(),
            "recent pane output"
        );
        assert_eq!(herdr.read("--help").await, Err(CockpitError::Invalid));
    });
    let calls = calls(home);
    assert_eq!(calls.iter().filter(|call| *call == "server").count(), 1);
    for expected in [
        "pane\trename\tw1:p1\tfirst",
        "pane\trun\tw1:p1\techo one",
        "pane\tsplit\tw1:p1\t--direction\tdown\t--no-focus",
        "pane\trun\tw1:p2\techo two",
    ] {
        assert!(
            calls.iter().any(|call| call == expected),
            "{expected}: {calls:?}"
        );
    }
    assert!(!calls.iter().any(|call| call.contains("echo again")));
    // The stand-in server ends by itself; wait so that its copy can be removed.
    let started = Instant::now();
    while home.join("server.up").exists() && started.elapsed() < Duration::from_secs(20) {
        std::thread::sleep(Duration::from_millis(100));
    }
}

unsafe extern "system" fn count_console(window: HWND, total: LPARAM) -> i32 {
    let mut name = [0_u16; 128];
    // SAFETY: `window` is supplied by EnumWindows, the buffer length is passed, and `total` is the
    // address of a usize that outlives the enumeration.
    unsafe {
        if IsWindowVisible(window) != 0 {
            let length = GetClassNameW(window, name.as_mut_ptr(), name.len() as i32);
            let name = String::from_utf16_lossy(&name[..length.max(0) as usize]);
            if name == "ConsoleWindowClass" || name == "CASCADIA_HOSTING_WINDOW_CLASS" {
                *(total as *mut usize) += 1;
            }
        }
    }
    1
}

fn console_windows() -> usize {
    let mut total = 0_usize;
    // SAFETY: the callback only writes through the pointer to `total`.
    unsafe { EnumWindows(Some(count_console), &mut total as *mut usize as LPARAM) };
    total
}

fn read_until(terminals: &Terminals, id: u32, text: &str, seen: &mut String) {
    let started = Instant::now();
    while !seen.contains(text) {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{text:?} not in {seen:?}"
        );
        seen.push_str(&String::from_utf8_lossy(&terminals.read(id).unwrap()));
    }
}

#[test]
fn the_client_runs_windowless_and_leaving_ends_it_and_its_children_within_two_seconds() {
    let temporary = tempfile::tempdir().unwrap();
    let herdr = fake(temporary.path());
    let before = console_windows();
    let terminals = Terminals::default();
    let id = terminals.open(&herdr, 80, 24).unwrap();
    let mut seen = String::new();
    read_until(&terminals, id, "fake-herdr client ready", &mut seen);
    terminals.write(id, "hello\r").unwrap();
    read_until(&terminals, id, "echo:hello", &mut seen);
    terminals.resize(id, 100, 30).unwrap();

    let pids = temporary.path().join("pids.log");
    let started = Instant::now();
    while fs::read_to_string(&pids)
        .unwrap_or_default()
        .lines()
        .count()
        < 2
    {
        assert!(started.elapsed() < Duration::from_secs(10), "no grandchild");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(console_windows() <= before, "a console window appeared");

    let leaving = Instant::now();
    terminals.close(id);
    // A running executable cannot be removed, so removal proves the client and grandchild are both gone.
    while fs::remove_file(temporary.path().join("herdr.exe")).is_err() {
        assert!(
            leaving.elapsed() < Duration::from_secs(2),
            "client outlived the view"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(leaving.elapsed() < Duration::from_secs(2));
    assert_eq!(terminals.read(id), Err(CockpitError::Closed));
}

#[test]
fn a_new_terminal_replaces_the_old_one_and_an_exit_is_reported() {
    let temporary = tempfile::tempdir().unwrap();
    let herdr = fake(temporary.path());
    let terminals = Terminals::default();
    let first = terminals.open(&herdr, 80, 24).unwrap();
    let second = terminals.open(&herdr, 80, 24).unwrap();
    assert_eq!(terminals.read(first), Err(CockpitError::Closed));
    terminals.close(first);
    let mut seen = String::new();
    read_until(&terminals, second, "ready", &mut seen);
    terminals.write(second, "exit\r").unwrap();
    let started = Instant::now();
    while terminals.read(second).is_ok() {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "exit not reported"
        );
    }
}
