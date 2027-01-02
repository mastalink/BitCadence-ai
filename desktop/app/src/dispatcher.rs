use crate::{agents, NativeClients};
use bcd_runtime_client::RuntimeState;
use serde::Deserialize;
use std::{
    fs,
    io::Write,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use tauri::Manager;
const LANES: &[(&str, &str)] = &[
    ("via-local", "muse-via"),
    ("antigravity", "agy-studio-7"),
    ("antigravity", "agy-studio-5"),
    ("antigravity", "agy-studio-6"),
    ("antigravity", "agy-studio-8"),
    ("codex", "codex-beast"),
    ("reviewer", "reviewer-beast"),
    ("chief", "chief-beast"),
    ("grok", "grok-beast"),
    ("claude", "claude-code"),
    ("claude", "claude-beast"),
    ("cio", "claude-cio"),
];
pub fn worker(profile: &str) -> Option<&'static str> {
    let id = profile.strip_prefix("Worker - ")?;
    LANES.iter().find(|(_, w)| *w == id).map(|(_, w)| *w)
}
fn dir() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(Path::to_owned)
}
pub fn runner() -> Option<PathBuf> {
    dir()
        .map(|p| p.join("Run-Worker.ps1"))
        .filter(|p| p.is_file())
}
#[derive(Deserialize)]
struct Config {
    #[serde(default)]
    max_workers: Option<u8>,
    gateway: PathBuf,
    runtime: PathBuf,
    python: PathBuf,
    packages: PathBuf,
    enabled: Vec<String>,
    hold: Vec<String>,
    #[serde(default)]
    recover_unleased: bool,
    #[serde(default)]
    cost_rank: std::collections::HashMap<String, u16>,
}
fn config(root: &Path) -> Option<Config> {
    serde_json::from_slice(&fs::read(root.join("dispatch.json")).ok()?).ok()
}
fn log(root: &Path, msg: &str) {
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join("dispatch.log"))
    {
        let _ = writeln!(f, "{} {}", chrono::Utc::now(), msg);
    }
}
fn boot(root: &Path, c: &Config, name: &str, src: &Path, args: &[&str]) -> std::io::Result<()> {
    let out = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(root.join(format!("{name}.log")))?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut paths = vec![c.python.clone()];
    paths.extend(std::env::split_paths(&path));
    let child = Command::new(root.join(format!("BitCadence-{name}.exe")))
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(out.try_clone()?)
        .stderr(out)
        .env("PYTHONHOME", &c.python)
        .env(
            "PATH",
            std::env::join_paths(paths).map_err(std::io::Error::other)?,
        )
        .env(
            "PYTHONPATH",
            std::env::join_paths([src.join("src"), c.packages.clone()])
                .map_err(std::io::Error::other)?,
        )
        .current_dir(src)
        .args(["-s", "-m", "mco.cli"])
        .args(args)
        .spawn()?;
    log(root, &format!("started {name} pid {}", child.id()));
    Ok(())
}
fn legacy_off(home: &Path) -> bool {
    let Ok(s) = fs::read_to_string(home.join("fleet.toml")) else {
        return false;
    };
    let Ok(value) = s.parse::<toml::Table>() else {
        return false;
    };
    value
        .get("workers")
        .and_then(|w| w.as_table())
        .is_some_and(|ws| {
            ws.values()
                .all(|w| w.get("mode").and_then(|v| v.as_str()) == Some("off"))
        })
}
#[derive(Deserialize)]
struct Job {
    id: String,
    status: String,
    target_agent_role: String,
    target_agent_id: Option<String>,
    #[serde(default)]
    priority: i64,
    #[serde(default)]
    lease_epoch: Option<u64>,
    #[serde(default)]
    leased_by_instance_id: Option<String>,
    #[serde(default)]
    started_at: Option<String>,
    #[serde(default)]
    lease_id: Option<String>,
    created_at: String,
}
fn matches(j: &Job, role: &str, id: &str) -> bool {
    j.target_agent_role == role
        && j.target_agent_id
            .as_deref()
            .is_none_or(|s| s.is_empty() || s == id)
}
fn queue(home: &Path) -> Option<Vec<Job>> {
    let db = rusqlite::Connection::open_with_flags(
        home.join("local.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .ok()?;
    let mut q=db.prepare("SELECT data FROM agent_jobs WHERE json_extract(data,'$.status') IN ('pending','leased','in_progress','running') AND coalesce(json_extract(data,'$.org_id'),'default')='default' AND json_extract(data,'$.archived_at') IS NULL").ok()?;
    let mut jobs = vec![];
    let mut rows = q.query([]).ok()?;
    while let Some(r) = rows.next().ok()? {
        jobs.push(serde_json::from_str::<Job>(r.get_ref(0).ok()?.as_str().ok()?).ok()?);
    }
    jobs.sort_by(|a, b| {
        b.priority
            .cmp(&a.priority)
            .then(a.created_at.cmp(&b.created_at))
    });
    Some(jobs)
}
fn meter(id: &str) -> &str {
    match id {
        "codex-beast" | "chief-beast" | "reviewer-beast" => "codex",
        "claude-code" | "claude-beast" | "claude-cio" => "claude",
        "grok-beast" => "grok",
        other => other,
    }
}

type Ranks = std::collections::HashMap<String, u16>;
type Capacity = std::collections::HashMap<String, u8>;

fn ranked(cost: &Ranks, capacity: &Capacity) -> Vec<(&'static str, &'static str)> {
    let mut lanes = LANES.to_vec();
    lanes.retain(|(_, id)| capacity.get(meter(id)) != Some(&0));
    lanes.sort_by_key(|&(_, id)| {
        (
            cost.get(id).copied().unwrap_or(u16::MAX),
            std::cmp::Reverse(capacity.get(meter(id)).copied()),
        )
    });
    lanes
}

fn first_pending(rows: &[serde_json::Value], expected: &str) -> bool {
    rows.first()
        .and_then(|row| row.get("id"))
        .and_then(|id| id.as_str())
        == Some(expected)
}

#[derive(serde::Serialize)]
pub(crate) struct DispatchView {
    paused: bool,
    slots: u8,
    recovery: bool,
    budget: Option<[u64; 4]>,
    total: usize,
    pending: Vec<(String, String, &'static str)>,
}

// Read-only local diagnostics. Never return job contents, tokens, or arbitrary paths.
pub(crate) fn configured() -> bool {
    dir().is_some_and(|root| root.join("dispatch.json").is_file())
}

fn budget(home: &Path) -> Option<[u64; 4]> {
    let policy: serde_json::Value =
        serde_json::from_slice(&fs::read(home.join("overture-policy.json")).ok()?).ok()?;
    let db = rusqlite::Connection::open_with_flags(
        home.join("local.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .ok()?;
    let (jobs,cents):(u64,u64)=db.query_row("SELECT count(*),coalesce(sum(cents),0) FROM overture_reservations WHERE day=date('now')",[],|r|Ok((r.get(0)?,r.get(1)?))).ok()?;
    Some([
        jobs,
        policy.get("daily_jobs")?.as_u64()?,
        cents,
        policy.get("daily_cents")?.as_u64()?,
    ])
}

pub(crate) fn overview(visible: Vec<bcd_gateway::Job>) -> Option<DispatchView> {
    let root = dir()?;
    let home = PathBuf::from(std::env::var_os("USERPROFILE")?).join(".mco");
    let c = config(&root)?;
    // Restrict local diagnostics to pending jobs the signed-in board can see.
    let visible: std::collections::HashSet<_> = visible
        .into_iter()
        .filter(|j| j.status == "pending")
        .map(|j| j.id)
        .collect();
    let jobs = queue(&home)?;
    let caps = crate::machine::dispatch_capacity(chrono::Utc::now().timestamp() as u64);
    let lanes = ranked(&c.cost_rank, &caps);
    let mut pending = Vec::new();
    let mut total = 0;
    for j in jobs
        .iter()
        .filter(|j| j.status == "pending" && visible.contains(&j.id))
    {
        total += 1;
        if pending.len() >= 40 {
            continue;
        }
        let Ok(uuid) = uuid::Uuid::parse_str(&j.id) else {
            continue;
        };
        let local =
            |&(role, id): &(&str, &str)| matches(j, role, id) && c.enabled.iter().any(|w| w == id);
        let reason = if c.hold.contains(&j.id) {
            "held"
        } else if root.join("runs").join(uuid.to_string()).exists() {
            "receipt"
        } else if !LANES.iter().any(local) {
            "external"
        } else if !lanes.iter().any(local) {
            "quota"
        } else if lanes
            .iter()
            .filter(|lane| local(lane))
            .all(|&(role, id)| busy(&jobs, &c, role, id))
        {
            "busy"
        } else {
            "pending"
        };
        let target = j
            .target_agent_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&j.target_agent_role);
        let safe = target.len() <= 64
            && target
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b));
        pending.push((
            uuid.to_string(),
            if safe {
                target.to_owned()
            } else {
                String::new()
            },
            reason,
        ));
    }
    Some(DispatchView {
        budget: budget(&home),
        recovery: c.recover_unleased,
        paused: root.join("pause").exists()
            || !legacy_off(&home)
            || c.enabled.is_empty()
            || c.max_workers == Some(0),
        slots: c.max_workers.unwrap_or(1).min(2),
        total,
        pending,
    })
}

fn busy(jobs: &[Job], c: &Config, role: &str, id: &str) -> bool {
    jobs.iter()
        .any(|x| matches(x, role, id) && (x.status != "pending" || c.hold.contains(&x.id)))
}

fn never_started(j: &Job) -> bool {
    j.status == "pending"
        && j.lease_epoch.unwrap_or(0) == 0
        && j.leased_by_instance_id.is_none()
        && j.lease_id.is_none()
        && j.started_at.is_none()
}

// A successful host start gets a second marker. Ambiguous launches and legacy receipts
// can never be replayed automatically. A job may recover once across restarts.
async fn recover(root: &Path, home: &Path, j: &Job, receipt: &Path) -> bool {
    let confirmed = receipt.with_extension("confirmed");
    let used = receipt.with_extension("recovered");
    if !never_started(j)
        || used.exists()
        || !confirmed.exists()
        || !receipt
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|m| m.elapsed().ok())
            .is_some_and(|age| age.as_secs() >= 120)
    {
        return false;
    }
    let Ok(label) = fs::read_to_string(receipt) else {
        return false;
    };
    let id = label.trim();
    if !LANES
        .iter()
        .any(|&(role, w)| w == id && j.target_agent_role == role)
        || !agents::ended_worker(&j.id, id).await
    {
        return false;
    }
    if root.join("pause").exists()
        || !config(root).is_some_and(|c| c.recover_unleased && !c.hold.contains(&j.id))
        || !queue(home).is_some_and(|rows| rows.iter().any(|r| r.id == j.id && never_started(r)))
    {
        return false;
    }
    if fs::hard_link(receipt, &used).is_err()
        || fs::remove_file(confirmed).is_err()
        || fs::remove_file(receipt).is_err()
    {
        return false;
    }
    log(
        root,
        &format!("rearmed unleased {} after confirmed exit {id}", j.id),
    );
    true
}

async fn tick(
    app: &tauri::AppHandle,
    root: &Path,
    home: &Path,
    http: &reqwest::Client,
) -> Option<()> {
    let c = config(root)?;
    if c.max_workers == Some(0)
        || c.enabled.is_empty()
        || !legacy_off(home)
        || root.join("pause").exists()
    {
        return None;
    }
    let clients = app.state::<NativeClients>();
    let status = clients.runtime.as_ref().ok()?.status().await.ok()?;
    if status.stop_active || status.maintenance || status.state != RuntimeState::Running {
        return None;
    }
    let jobs = queue(home)?;
    if !jobs
        .iter()
        .any(|j| j.status == "pending" && LANES.iter().any(|&(role, id)| matches(j, role, id)))
    {
        return Some(());
    }
    let remaining = crate::machine::dispatch_capacity(chrono::Utc::now().timestamp() as u64);
    let lanes = ranked(&c.cost_rank, &remaining);
    let mut checked = std::collections::HashMap::new();
    for j in jobs
        .iter()
        .filter(|j| j.status == "pending" && !c.hold.contains(&j.id))
    {
        let Ok(uuid) = uuid::Uuid::parse_str(&j.id) else {
            continue;
        };
        let receipt = root.join("runs").join(uuid.to_string());
        if receipt.exists() {
            if c.recover_unleased {
                recover(root, home, j, &receipt).await;
            }
            continue;
        }
        for &(role, id) in &lanes {
            if !matches(j, role, id) || !c.enabled.iter().any(|x| x == id) {
                continue;
            }
            if busy(&jobs, &c, role, id) {
                continue;
            }
            // One inbox snapshot per lane per tick, including empty and failed reads.
            let rows = if let Some(rows) = checked.get(id) {
                rows
            } else {
                checked.insert(id, Vec::new());
                let Ok(token) = fs::read_to_string(home.join("tokens").join(format!("{id}.token")))
                else {
                    continue;
                };
                let Ok(res) = http
                    .get(format!(
                        "http://127.0.0.1:18789/api/jobs/pending?role={role}&instance_id={id}"
                    ))
                    .bearer_auth(token.trim())
                    .send()
                    .await
                else {
                    continue;
                };
                if !res.status().is_success() {
                    continue;
                }
                let Ok(rows) = res.json::<Vec<serde_json::Value>>().await else {
                    continue;
                };
                checked.insert(id, rows);
                checked.get(id)?
            };
            if !first_pending(rows, &j.id) {
                continue;
            }
            if root.join("pause").exists() || !legacy_off(home) {
                return None;
            }
            let latest = config(root)?;
            if latest.hold != c.hold
                || latest.enabled != c.enabled
                || latest.max_workers != c.max_workers
                || latest.cost_rank != c.cost_rank
            {
                return None;
            }
            let Ok(mut f) = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&receipt)
            else {
                continue;
            };
            let _ = writeln!(f, "{id}");
            drop(f);
            match agents::dispatch(
                &uuid.to_string(),
                id,
                if j.target_agent_id.as_deref() == Some(id) {
                    c.max_workers.unwrap_or(1)
                } else {
                    1
                },
            )
            .await
            {
                Ok(true) => {
                    let _ = fs::write(receipt.with_extension("confirmed"), b"started");
                    log(root, &format!("dispatched {uuid} {id}"));
                }
                Ok(false) => {
                    let _ = fs::remove_file(receipt);
                }
                Err(_) => log(
                    root,
                    &format!("launch uncertain {uuid} {id}, review required"),
                ),
            }
            return Some(());
        }
    }
    Some(())
}
pub fn start(app: tauri::AppHandle) {
    let Some(root) = dir() else { return };
    let Some(c) = config(&root) else { return };
    let Ok(user) = app.path().home_dir() else {
        return;
    };
    let home = user.join(".mco");
    if !legacy_off(&home) {
        log(&root, "legacy fleet enabled, dispatch blocked");
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(http) = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
        else {
            return;
        };
        let _ = fs::create_dir_all(root.join("runs"));
        if tokio::net::TcpStream::connect("127.0.0.1:18789")
            .await
            .is_err()
            && boot(
                &root,
                &c,
                "Gateway",
                &c.gateway,
                &["serve", "--host", "127.0.0.1", "--port", "18789"],
            )
            .is_err()
        {
            log(&root, "gateway start failed");
            return;
        }
        let clients = app.state::<NativeClients>();
        let Ok(runtime) = &clients.runtime else {
            return;
        };
        if matches!(
            runtime.status().await,
            Err(bcd_runtime_client::RuntimeError::Offline)
        ) && boot(
            &root,
            &c,
            "Runtime",
            &c.runtime,
            &["runtime", "run", "--no-gateway", "--no-scheduler"],
        )
        .is_err()
        {
            log(&root, "runtime start failed");
            return;
        }
        if root.join("via_collector.json").is_file() {
            let collector_root = root.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    if !collector_root.join("pause").exists() {
                        let Some(c) = config(&collector_root) else {
                            break;
                        };
                        let original_path = std::env::var_os("PATH").unwrap_or_default();
                        let path = std::env::join_paths(
                            std::iter::once(c.python.clone())
                                .chain(std::env::split_paths(&original_path)),
                        );
                        let Ok(path) = path else { break };
                        let status = tokio::process::Command::new(
                            collector_root.join("BitCadence-Muse.exe"),
                        )
                        .args(["-s", "via_collector.py"])
                        .env("PYTHONHOME", &c.python)
                        .env("PATH", path)
                        .current_dir(&collector_root)
                        .creation_flags(0x08000000)
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status()
                        .await;
                        if !status.is_ok_and(|s| s.success()) {
                            log(&collector_root, "Via collector bridge returned an error");
                        }
                    }
                    tokio::time::sleep(Duration::from_secs(1800)).await;
                }
            });
        }
        log(&root, "dispatcher started");
        loop {
            tokio::time::sleep(Duration::from_secs(15)).await;
            let _ = tick(&app, &root, &home, &http).await;
        }
    });
}
fn slot(active: &[&str], next: &str, limit: u8) -> bool {
    active.len() < usize::from(limit.min(2)) && !active.contains(&next)
}
fn headroom(cpu: f64, ram: u32, available: u64) -> bool {
    cpu < 60.0 && ram < 70 && available >= 8 * 1024 * 1024 * 1024
}
#[allow(unsafe_code)]
fn sample() -> Option<(u64, u64, u32, u64)> {
    use windows_sys::Win32::{
        Foundation::FILETIME,
        System::{
            SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
            Threading::GetSystemTimes,
        },
    };
    fn ticks(f: FILETIME) -> u64 {
        (u64::from(f.dwHighDateTime) << 32) | u64::from(f.dwLowDateTime)
    }
    let (mut idle, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    let mut mem = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: Windows fills valid, distinct stack outputs. dwLength is initialized above.
    if unsafe {
        GetSystemTimes(&mut idle, &mut kernel, &mut user) == 0
            || GlobalMemoryStatusEx(&mut mem) == 0
    } {
        return None;
    }
    Some((
        ticks(idle),
        ticks(kernel) + ticks(user),
        mem.dwMemoryLoad,
        mem.ullAvailPhys,
    ))
}
pub async fn admit(active: &[&str], next: &str, limit: u8) -> bool {
    if !slot(active, next, limit) {
        return false;
    }
    if active.is_empty() {
        return true;
    }
    let Some((idle, total, ram, available)) = sample() else {
        return false;
    };
    if !headroom(0.0, ram, available) {
        return false;
    }
    tokio::time::sleep(Duration::from_secs(2)).await;
    let Some((new_idle, new_total, ram, available)) = sample() else {
        return false;
    };
    let elapsed = new_total.saturating_sub(total);
    let free = new_idle.saturating_sub(idle);
    if elapsed == 0 || free > elapsed {
        return false;
    }
    let cpu = 100.0 * (elapsed - free) as f64 / elapsed as f64;
    let ok = headroom(cpu, ram, available);
    if let Some(root) = dir() {
        log(
            &root,
            &format!("second slot {next} CPU {cpu:.1}% RAM {ram}% admitted={ok}"),
        )
    }
    ok && dir().is_some_and(|root| !root.join("pause").exists())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inbox_failures_never_match() {
        assert!(!first_pending(&[], "a"));
        assert!(!first_pending(
            &[serde_json::json!({}), serde_json::json!({"id":"a"})],
            "a"
        ));
        assert!(first_pending(&[serde_json::json!({"id":"a"})], "a"));
    }
    #[test]
    fn ranking_obeys_shared_limits_price_and_headroom() {
        assert_eq!(ranked(&Ranks::new(), &Capacity::new()), LANES);
        let mut caps = Capacity::from([
            ("codex".into(), 0),
            ("agy-studio-7".into(), 50),
            ("agy-studio-8".into(), 90),
        ]);
        let lanes = ranked(&Ranks::new(), &caps);
        assert!(!lanes.iter().any(|(_, id)| meter(id) == "codex"));
        assert_eq!(lanes[0].1, "agy-studio-8");
        let prices = Ranks::from([("agy-studio-7".into(), 1)]);
        assert_eq!(ranked(&prices, &caps)[0].1, "agy-studio-7");
        caps.insert("agy-studio-7".into(), 0);
        assert_eq!(ranked(&prices, &caps)[0].1, "agy-studio-8");
    }
    #[test]
    fn bounded_admission() {
        assert!(!slot(&["a"], "a", 2));
        assert!(!slot(&["a"], "b", 1));
        assert!(slot(&["a"], "b", 2));
        assert!(!slot(&["a", "b"], "c", 255));
        assert!(headroom(59.9, 69, 8 << 30));
        assert!(!headroom(60.0, 50, 10 << 30));
        assert!(!headroom(10.0, 70, 10 << 30));
        assert!(!headroom(10.0, 30, 7 << 30));
    }
    #[test]
    fn closed_profiles() {
        assert_eq!(worker("Worker - muse-via"), Some("muse-via"));
        assert_eq!(worker("Worker - agy-studio-7"), Some("agy-studio-7"));
        for name in [
            "Worker - claude-light",
            "Worker - stealth-beast",
            "Worker - ..",
            "Worker - agy-studio-7 & echo",
        ] {
            assert!(worker(name).is_none())
        }
    }
    #[test]
    fn pinned() {
        let mut j = Job {
            id: String::new(),
            status: "pending".into(),
            target_agent_role: "claude".into(),
            target_agent_id: Some("claude-desktop".into()),
            priority: 0,
            lease_epoch: None,
            leased_by_instance_id: None,
            started_at: None,
            lease_id: None,
            created_at: String::new(),
        };
        assert!(never_started(&j));
        j.lease_epoch = Some(1);
        assert!(!never_started(&j));
        j.lease_epoch = None;
        j.lease_id = Some("proof".into());
        assert!(!never_started(&j));
        assert!(!matches(&j, "claude", "claude-code"));
        j.target_agent_id = None;
        assert!(matches(&j, "claude", "claude-code"));
        assert!(!matches(&j, "codex", "codex-beast"));
    }
}
