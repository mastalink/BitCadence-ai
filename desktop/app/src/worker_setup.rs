//! Targeted setup and recovery for enrolled Windows wakers. The supervisor
//! and Task Scheduler retain ownership of running workers.
use crate::{confirm, NativeClients};
use bcd_gateway::Presence;
use bcd_runtime_client::{ProcessState, RuntimeState};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{State, WebviewWindow};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum WorkerTaskAction {
    Setup,
    Repair,
    Recover,
}

#[derive(Serialize)]
pub struct WorkerPlan {
    task: String,
    state: String,
    message: String,
    actions: Vec<WorkerTaskAction>,
}

#[derive(Deserialize)]
struct SchedulerPlan {
    state: String,
    message: String,
    actions: Vec<WorkerTaskAction>,
}

#[derive(Deserialize)]
struct FleetFile {
    workers: std::collections::HashMap<String, FleetWorker>,
}

#[derive(Deserialize)]
struct FleetWorker {
    role: String,
    instance: Option<String>,
    mode: String,
    exec: Option<PathBuf>,
    min_interval: Option<f64>,
}

fn identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn unattended_waker(home: &std::path::Path, id: &str) -> Result<FleetWorker, String> {
    let path = home.join("fleet.toml");
    let meta = std::fs::metadata(&path).map_err(|_| "No local fleet is configured.")?;
    if !meta.is_file() || meta.len() > 128 * 1024 {
        return Err("Invalid local fleet configuration.".into());
    }
    let text = std::fs::read_to_string(path).map_err(|_| "Cannot read the local fleet.")?;
    let mut fleet: FleetFile =
        toml::from_str(&text).map_err(|_| "Invalid local fleet configuration.")?;
    let worker = fleet
        .workers
        .remove(id)
        .ok_or("This worker is managed on another machine.")?;
    if worker.mode != "waker"
        || worker.instance.as_deref().is_some_and(|name| name != id)
        || !identifier(&worker.role)
    {
        return Err("This local profile is disabled or owned by another launcher.".into());
    }
    Ok(worker)
}

async fn check_plan(
    clients: &NativeClients,
    id: &str,
    action: Option<WorkerTaskAction>,
) -> Result<WorkerPlan, String> {
    if !identifier(id) {
        return Err("Invalid worker ID.".into());
    }
    let user = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or("Windows profile unavailable.")?;
    let profile = unattended_waker(&user.join(".mco"), id)?;
    let task = format!("BitCadence-wake-{}-{id}", profile.role);
    let runtime = clients
        .runtime
        .as_ref()
        .map_err(|_| "Runtime unavailable.")?;
    let gateway = clients
        .gateway
        .as_ref()
        .map_err(|_| "Gateway unavailable.")?;
    let (status, processes, presence) =
        tokio::join!(runtime.status(), runtime.workers(), gateway.presence());
    let status = status.map_err(|_| "Cannot verify the local runtime.")?;
    if status.state != RuntimeState::Observing || status.maintenance || status.stop_active {
        return Err("The current runtime owns worker lifecycle controls.".into());
    }
    let processes = processes.map_err(|_| "Cannot verify the worker process.")?;
    let worker = processes
        .iter()
        .find(|worker| worker.instance.as_deref() == Some(id))
        .ok_or("The observer has not loaded this worker profile.")?;
    let presence = presence.map_err(|_| "Cannot verify worker enrollment.")?;
    let agent = presence
        .iter()
        .find(|agent| agent.instance_id == id)
        .ok_or("This worker still needs gateway enrollment.")?;
    if matches!(agent.effective_status, Presence::Disabled) {
        return Err("This worker is disabled in the gateway.".into());
    }
    if worker.pid.is_some()
        || !matches!(worker.state, ProcessState::Stopped)
        || !matches!(agent.effective_status, Presence::Offline)
    {
        if action.is_some() {
            return Err("Worker is online or its stopped state cannot be verified.".into());
        }
        return Ok(WorkerPlan { task, state: "held".into(), actions: Vec::new(),
            message: "The current launcher owns this worker. Setup and recovery are available after it stops.".into() });
    }
    let jobs = gateway
        .jobs()
        .await
        .map_err(|_| "Cannot verify the worker's leases.")?;
    if jobs.len() >= 500
        || jobs.iter().any(|job| {
            matches!(job.status.as_str(), "leased" | "in_progress" | "running")
                && (job.leased_by_instance_id == id || job.target_agent_id == id)
        })
    {
        return Err("Cannot confirm that the worker is free of active leases.".into());
    }
    let result = scheduler(&user, id, &profile, &task, action).await?;
    Ok(WorkerPlan {
        task,
        state: result.state,
        message: result.message,
        actions: result.actions,
    })
}

#[tauri::command]
pub async fn worker_setup_plan(
    clients: State<'_, NativeClients>,
    id: String,
) -> Result<WorkerPlan, String> {
    check_plan(&clients, &id, None).await
}

#[tauri::command]
pub async fn worker_setup_apply(
    window: WebviewWindow,
    clients: State<'_, NativeClients>,
    id: String,
    action: WorkerTaskAction,
) -> Result<WorkerPlan, String> {
    let _guard = clients
        .worker_setup
        .try_lock()
        .map_err(|_| "Another worker operation is in progress.")?;
    let plan = check_plan(&clients, &id, None).await?;
    if !plan.actions.contains(&action) {
        return Err("The worker is not eligible for this operation.".into());
    }
    let effect = match action {
        WorkerTaskAction::Setup => "Create a per-user Windows sign-in task for",
        WorkerTaskAction::Repair => {
            "Restore the task's hidden, single-instance recovery settings for"
        }
        WorkerTaskAction::Recover => "Start the existing background worker",
    };
    if !confirm::confirm(window, format!("{effect} {id}?\n\nTask: {}", plan.task))
        .await
        .map_err(|_| "Cannot open the Windows confirmation.")?
    {
        return Ok(plan);
    }
    check_plan(&clients, &id, Some(action)).await
}

#[cfg(windows)]
async fn scheduler(
    user: &std::path::Path,
    id: &str,
    profile: &FleetWorker,
    task: &str,
    action: Option<WorkerTaskAction>,
) -> Result<SchedulerPlan, String> {
    use std::{process::Stdio, time::Duration};
    // Only a preconfigured launcher in the owner's BitCadence folder.
    let wrapper = user.join(".mco").join("bin").join(format!("{id}-run.cmd"));
    let configured = profile
        .exec
        .as_ref()
        .ok_or("The worker profile has no launcher.")?;
    let actual = std::fs::canonicalize(&wrapper)
        .map_err(|_| "The configured worker launcher is missing.")?;
    if std::fs::canonicalize(configured).ok().as_ref() != Some(&actual)
        || actual.parent()
            != std::fs::canonicalize(user.join(".mco").join("bin"))
                .ok()
                .as_deref()
    {
        return Err(
            "Worker launcher must match its local fleet profile and BitCadence launcher directory."
                .into(),
        );
    }
    let token_file = user.join(".mco").join("tokens").join(format!("{id}.token"));
    if !token_file
        .metadata()
        .is_ok_and(|meta| meta.is_file() && meta.len() > 0)
    {
        return Err("The worker's local gateway credential is missing.".into());
    }
    let interval = profile.min_interval.unwrap_or(10.0);
    if !interval.is_finite() || !(1.0..=3600.0).contains(&interval) {
        return Err("The worker poll interval is outside the supported range.".into());
    }
    let system = std::env::var_os("SystemRoot").ok_or("Windows scheduler unavailable.")?;
    let shell = PathBuf::from(system).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    let output = tokio::time::timeout(
        Duration::from_secs(14),
        tokio::process::Command::new(shell)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                include_str!("worker-scheduler.ps1"),
            ])
            .env(
                "BCD_MAINT_ACTION",
                match action {
                    None => "plan",
                    Some(WorkerTaskAction::Setup) => "setup",
                    Some(WorkerTaskAction::Repair) => "repair",
                    Some(WorkerTaskAction::Recover) => "recover",
                },
            )
            .env("BCD_MAINT_TASK", task)
            .env("BCD_MAINT_ID", id)
            .env("BCD_MAINT_ROLE", &profile.role)
            .env("BCD_MAINT_WRAPPER", &wrapper)
            .env("BCD_MAINT_INTERVAL", interval.to_string())
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| "Windows Task Scheduler did not reply.")?
    .map_err(|_| "Windows Task Scheduler is unavailable.")?;
    if !output.status.success() || output.stdout.len() > 4096 {
        return Err("Task Scheduler could not verify or apply the worker operation.".into());
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "Invalid worker task status.".into())
}

#[cfg(not(windows))]
async fn scheduler(
    _: &std::path::Path,
    _: &str,
    _: &FleetWorker,
    _: &str,
    _: Option<WorkerTaskAction>,
) -> Result<SchedulerPlan, String> {
    Err("Local worker setup requires Windows.".into())
}
