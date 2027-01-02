#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![deny(unsafe_code)]

#[cfg(windows)]
mod agents;
#[cfg(not(windows))]
mod agents {
    macro_rules! unsupported {
        ($($name:ident),*) => { $(
            #[tauri::command]
            pub fn $name() -> Result<(), &'static str> { Err("Local agent sessions require Windows.") }
        )* };
    }
    pub mod changes {
        #[tauri::command]
        pub fn agent_changes() -> Result<(), &'static str> {
            Err("Windows required")
        }
    }
    unsupported!(
        agent_profiles,
        agent_folder,
        agent_start,
        agent_sessions,
        agent_read,
        agent_meter,
        agent_write,
        agent_resize,
        agent_stop
    );
}
#[cfg(windows)]
mod dispatcher;
mod budgets;
mod cockpit;
mod confirm;
mod inventory;
mod machine;
mod plugins;
mod shell;
mod worker_setup;

use std::{
    io::{self, Write},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use bcd_gateway::workspace::{Calendar, Helpers, Portfolio, Schedules};
use bcd_gateway::{Approvals, Event, Events, Gateway, GatewayError, GatewayEvent, Job};
use bcd_runtime_client::{RuntimeClient, RuntimeError, RuntimeStatus};
use tauri::Manager;
use tokio::sync::Mutex;

struct NativeClients {
    gateway: Result<Gateway, GatewayError>,
    events: Mutex<Events>,
    runtime: Result<RuntimeClient, RuntimeError>,
    machine_control: Mutex<()>,
    job_action: Mutex<()>,
    worker_setup: Mutex<()>,
}

#[tauri::command]
async fn runtime_status(
    clients: tauri::State<'_, NativeClients>,
) -> Result<RuntimeStatus, RuntimeError> {
    clients
        .runtime
        .as_ref()
        .map_err(|error| *error)?
        .status()
        .await
}

/// Read-only projection emitted by the OpenShell sidecar. Missing or malformed snapshots stay unavailable.
#[tauri::command]
fn openshell_snapshot(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let path = app
        .path()
        .home_dir()
        .map_err(|e| e.to_string())?
        .join(".bitcadence")
        .join("openshell.json");
    let bytes =
        std::fs::read(path).map_err(|_| "OpenShell snapshot is not available yet".to_string())?;
    if bytes.len() > 256 * 1024 {
        return Err("OpenShell snapshot is too large".into());
    }
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "OpenShell snapshot is invalid".to_string())?;
    if !value.get("updated_at").and_then(|v| v.as_str()).is_some()
        || !value.get("events").and_then(|v| v.as_array()).is_some()
    {
        return Err("OpenShell snapshot has an unsupported shape".into());
    }
    Ok(value)
}

/// Minimal, read-only release view. Only fields intended for the release monitor cross IPC.
#[tauri::command]
fn openshell_release_snapshot(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let path = app.path().home_dir().map_err(|e| e.to_string())?.join(".bitcadence").join("openshell.json");
    let bytes = std::fs::read(path).map_err(|_| "OpenShell release snapshot is not available yet".to_string())?;
    if bytes.len() > 256 * 1024 { return Err("OpenShell snapshot is too large".into()); }
    let value: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| "OpenShell snapshot is invalid".to_string())?;
    let release = value.get("release").ok_or_else(|| "OpenShell release snapshot is not available yet".to_string())?;
    let updated_at = value.get("updated_at").and_then(|v| v.as_str()).unwrap_or("");
    let id = release.get("id").and_then(|v| v.as_str()).ok_or("Release id is missing")?;
    let sha256 = release.get("sha256").and_then(|v| v.as_str()).ok_or("Release hash is missing")?;
    let artifact = release.get("artifact").and_then(|v| v.as_str()).ok_or("Release artifact is missing")?;
    let profiles = release.get("profiles").and_then(|v| v.as_array()).ok_or("Release profiles are missing")?;
    let events = release.get("events").and_then(|v| v.as_array()).ok_or("Release events are missing")?;
    let profiles: Vec<serde_json::Value> = profiles.iter().filter_map(|profile| {
        let role = profile.get("role")?.as_str()?;
        if !["Foreman", "Builder", "Reviewer", "Delivery"].contains(&role) { return None; }
        Some(serde_json::json!({
            "role": role,
            "sandbox": profile.get("sandbox").and_then(|v| v.as_str()).unwrap_or("—"),
            "policy": profile.get("policy").and_then(|v| v.as_str()).unwrap_or("—"),
            "status": profile.get("status").and_then(|v| v.as_str()).unwrap_or("unknown"),
            "detail": profile.get("detail").and_then(|v| v.as_str()).unwrap_or("No detail reported")
        }))
    }).collect();
    let events: Vec<&str> = events.iter().filter_map(|v| v.as_str()).rev().take(8).collect::<Vec<_>>().into_iter().rev().collect();
    Ok(serde_json::json!({ "updated_at": updated_at, "id": id, "sha256": sha256, "artifact": artifact, "profiles": profiles, "events": events }))
}

#[tauri::command]
fn open_release_monitor() -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new(std::env::current_exe().map_err(|e| e.to_string())?)
            .arg("--release-monitor").creation_flags(CREATE_NO_WINDOW).spawn()
            .map_err(|e| format!("Could not open release monitor: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    { Err("Release monitor requires Windows".into()) }
}

impl NativeClients {
    fn gateway(&self) -> Result<&Gateway, GatewayError> {
        self.gateway.as_ref().map_err(|error| *error)
    }
}

#[tauri::command]
async fn gateway_operator(clients: tauri::State<'_, NativeClients>) -> Result<bool, GatewayError> {
    Ok(clients.gateway()?.operator_ready().await)
}

#[tauri::command]
async fn gateway_job(
    clients: tauri::State<'_, NativeClients>,
    job_id: String,
) -> Result<Job, GatewayError> {
    clients.gateway()?.job(&job_id).await
}

#[tauri::command]
async fn gateway_job_action(
    window: tauri::WebviewWindow,
    clients: tauri::State<'_, NativeClients>,
    action: bcd_gateway::JobAction,
) -> Result<bcd_gateway::JobActionReceipt, GatewayError> {
    let gateway = clients.gateway()?;
    let _guard = clients
        .job_action
        .try_lock()
        .map_err(|_| GatewayError::Denied)?;
    let prepared = gateway.prepare_job_action(action).await?;
    if !confirm::confirm(window, prepared.question().to_owned())
        .await
        .map_err(|_| GatewayError::Denied)?
    {
        return Err(GatewayError::ActionCancelled);
    }
    gateway.submit_job_action(prepared).await
}

#[tauri::command]
async fn gateway_jobs(clients: tauri::State<'_, NativeClients>) -> Result<Vec<Job>, GatewayError> {
    clients.gateway()?.jobs().await
}

#[tauri::command]
async fn gateway_approvals(
    clients: tauri::State<'_, NativeClients>,
) -> Result<Approvals, GatewayError> {
    clients.gateway()?.approvals().await
}

#[tauri::command]
async fn gateway_portfolio(
    clients: tauri::State<'_, NativeClients>,
) -> Result<Portfolio, GatewayError> {
    clients.gateway()?.portfolio().await
}

#[tauri::command]
async fn gateway_helpers(
    clients: tauri::State<'_, NativeClients>,
) -> Result<Helpers, GatewayError> {
    clients.gateway()?.helpers().await
}

#[tauri::command]
async fn gateway_schedules(
    clients: tauri::State<'_, NativeClients>,
) -> Result<Schedules, GatewayError> {
    clients.gateway()?.schedules().await
}

#[tauri::command]
async fn gateway_schedule_calendar(
    clients: tauri::State<'_, NativeClients>,
) -> Result<Calendar, GatewayError> {
    clients.gateway()?.schedule_calendar().await
}

#[tauri::command]
async fn gateway_events(
    clients: tauri::State<'_, NativeClients>,
) -> Result<Vec<Event>, GatewayError> {
    clients.gateway()?.events().await
}

#[tauri::command]
async fn gateway_job_events(
    clients: tauri::State<'_, NativeClients>,
    job_id: String,
) -> Result<Vec<Event>, GatewayError> {
    clients.gateway()?.job_events(&job_id).await
}

#[tauri::command]
async fn gateway_next_event(
    clients: tauri::State<'_, NativeClients>,
) -> Result<GatewayEvent, GatewayError> {
    clients.gateway()?;
    let mut events = clients
        .events
        .try_lock()
        .map_err(|_| GatewayError::Unavailable)?;
    events.next_event().await
}

struct SelfTest {
    started: Instant,
    budgets: bool,
    reported: AtomicBool,
}

#[tauri::command]
fn report_first_paint(
    app: tauri::AppHandle,
    test: tauri::State<'_, Option<SelfTest>>,
    first_paint_ms: f64,
    first_contentful_paint_ms: f64,
    offline_visible: bool,
) -> Result<bool, String> {
    let Some(test) = test.inner() else {
        let bundled = std::env::current_exe()
            .ok()
            .and_then(|exe| {
                exe.parent()
                    .map(|dir| dir.join("bitcadence-runtime/python.exe"))
            })
            .is_some_and(|python| python.is_file());
        return Ok(bundled);
    };
    if !first_paint_ms.is_finite()
        || !first_contentful_paint_ms.is_finite()
        || first_paint_ms < 0.0
        || first_contentful_paint_ms < first_paint_ms
        || !offline_visible
    {
        app.exit(1);
        return Err("Offline screen did not paint".into());
    }

    if test.reported.swap(true, Ordering::AcqRel) {
        return Ok(false);
    }
    let elapsed_ms = test.started.elapsed().as_secs_f64() * 1000.0;
    if test.budgets {
        std::thread::spawn(move || {
            let result = match budgets::run(&app, elapsed_ms) {
                Ok(report) => report,
                Err(error) => serde_json::json!({
                    "ok": false,
                    "startup_to_paint_report_ms": elapsed_ms,
                    "error": error
                }),
            };
            let ok = result["ok"].as_bool() == Some(true);
            finish_self_test(&app, result, ok);
        });
        return Ok(false);
    }
    let result = serde_json::json!({
        "ok": true,
        "first_paint_ms": first_paint_ms,
        "first_contentful_paint_ms": first_contentful_paint_ms,
        "startup_to_paint_report_ms": elapsed_ms,
        "runtime_state": "offline",
        "offline_visible": offline_visible
    });
    finish_self_test(&app, result, true);
    Ok(false)
}

fn finish_self_test(app: &tauri::AppHandle, result: serde_json::Value, ok: bool) {
    if let Err(error) = writeln!(io::stdout().lock(), "{result}") {
        eprintln!("Could not write self-test report: {error}");
        app.exit(1);
        return;
    }
    app.exit(i32::from(!ok));
}

fn main() {
    let started = Instant::now();
    let args: Vec<String> = std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    #[cfg(windows)]
    if args.len() == 2 && args[1] == "--workspace-host" {
        let _ = agents::serve();
        return;
    }
    let budget_test = args
        .get(1..)
        .is_some_and(|args| args == ["--self-test", "--budgets"]);
    let self_test = budget_test || (args.len() == 2 && args[1] == "--self-test");
    let launch_route = shell::link_from_args(&args);
    let mut context = tauri::generate_context!();
    let release_monitor = args.iter().any(|arg| arg == "--release-monitor");
    if release_monitor {
        for win in &mut context.config_mut().app.windows {
            win.title = "OpenShell Release Monitor".into();
            win.width = 1200.0;
            win.height = 720.0;
            win.min_width = Some(960.0);
            win.min_height = Some(600.0);
            win.visible = true;
            win.focus = false;
        }
        let isolated = tauri::Builder::default()
            .append_invoke_initialization_script("if (window === window.top) window.__releaseMonitor = true;")
            .invoke_handler(tauri::generate_handler![openshell_release_snapshot])
            .run(context);
        if let Err(error) = isolated { eprintln!("Release monitor startup failed: {error}"); std::process::exit(1); }
        return;
    }
    let mut builder = tauri::Builder::default();
    if !self_test {
        // First plugin: a second launch (including a deep link) hands over to the running window and exits.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // An unattended startup or upgrade handoff must not activate the
            // existing desktop, including when an embedded prompt has focus.
            if args.get(1).is_some_and(|arg| arg == "--background-switch") {
                return;
            }
            match shell::link_from_args(&args) {
                Some(route) => shell::open(app, route),
                None => shell::show_main(app),
            }
        }));
    }
    if args.get(1).is_some_and(|s| s == "--background-switch") {
        // Optional desktop upgrade handoff when the old idle host already expired.
        // Only fixed read-only meters may resume. Never launch an interactive shell.
        if let Some(slot @ (0 | 5..=8)) = args
            .get(2)
            .and_then(|s| s.strip_prefix("--resume-meter="))
            .and_then(|s| s.parse::<u8>().ok())
        {
            builder = builder.append_invoke_initialization_script(format!(
                "if (window === window.top) window.__resumeMeter = {slot};"
            ));
        }
        for win in &mut context.config_mut().app.windows {
            win.visible = false;
            win.focus = false;
        }
    }
    let result = builder
        .manage(self_test.then_some(SelfTest {
            started,
            budgets: budget_test,
            reported: AtomicBool::new(false),
        }))
        .manage(shell::Navigation::default())
        .manage(shell::CloseToTray::default())
        .manage(cockpit::Cockpit::default())
        .on_window_event(shell::on_window_event)
        // A reloaded page has lost its terminal, so the client it opened must not live on.
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Started {
                webview.state::<cockpit::Cockpit>().close_all();
            }
        })
        .setup(move |app| {
            if let Some(route) = launch_route {
                app.state::<shell::Navigation>().push(route);
            }
            if budget_test {
                shell::install_tray(app.handle())?;
            } else if !self_test {
                // The window works without a tray, so a tray failure is reported and not fatal.
                if let Err(error) = shell::install_tray(app.handle()) {
                    eprintln!("Tray icon unavailable: {error}");
                }
            }
            let mco_home = if self_test {
                Err(RuntimeError::Offline)
            } else {
                app.path()
                    .home_dir()
                    .map(|home| home.join(".mco"))
                    .map_err(|_| RuntimeError::Offline)
            };
            app.manage(plugins::Plugins::new(mco_home.clone()));
            let runtime = mco_home.and_then(RuntimeClient::new);
            app.manage(NativeClients {
                gateway: if self_test {
                    Err(GatewayError::NotEnrolled)
                } else {
                    Gateway::new()
                },
                events: Mutex::new(Events::default()),
                runtime,
                machine_control: Mutex::default(),
                job_action: Mutex::default(),
                worker_setup: Mutex::default(),
            });
            #[cfg(windows)]
            if !self_test {
                machine::start_refresh(app.handle().clone());
                dispatcher::start(app.handle().clone());
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                    let installed = std::path::Path::new(r"C:\AI\BitCadence\Overture\BitCadence-Overture.exe");
                    if std::env::current_exe().ok().as_deref() == Some(installed) {
                        let helper = installed.with_file_name("BitCadence-OpenShell.exe");
                        if helper.is_file() {
                            if let Err(error) = std::process::Command::new(helper)
                                .creation_flags(CREATE_NO_WINDOW)
                                .spawn()
                            {
                                eprintln!("OpenShell helper unavailable: {error}");
                            }
                        }
                    }
                }
            }
            if self_test {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(20));
                    if !handle
                        .state::<Option<SelfTest>>()
                        .as_ref()
                        .is_some_and(|test| test.reported.load(Ordering::Acquire))
                    {
                        eprintln!("Timed out waiting for the offline screen to paint");
                        handle.exit(1);
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            report_first_paint,
            runtime_status,
            openshell_snapshot,
            openshell_release_snapshot,
            open_release_monitor,
            machine::machine_overview,
            machine::machine_inventory,
            worker_setup::worker_setup_plan,
            worker_setup::worker_setup_apply,
            machine::machine_control,
            gateway_jobs,
            gateway_operator,
            gateway_job,
            gateway_job_action,
            gateway_portfolio,
            gateway_helpers,
            gateway_schedules,
            gateway_schedule_calendar,
            gateway_approvals,
            gateway_events,
            gateway_job_events,
            gateway_next_event,
            plugins::plugin_list,
            plugins::plugin_pause,
            plugins::plugin_approve,
            plugins::plugin_enable,
            plugins::plugin_run_action,
            plugins::plugin_action_result,
            shell::next_navigation,
            shell::notify,
            shell::integration_status,
            shell::set_link_handler,
            shell::set_native_notifications,
            shell::set_close_to_tray,
            agents::changes::agent_changes,
            agents::agent_profiles,
            agents::agent_folder,
            agents::agent_start,
            agents::agent_sessions,
            agents::agent_read,
            agents::agent_meter,
            agents::agent_write,
            agents::agent_resize,
            agents::agent_stop,
            cockpit::cockpit_status,
            cockpit::cockpit_panes,
            cockpit::cockpit_pane_read,
            cockpit::cockpit_run_job,
            cockpit::cockpit_terminal_open,
            cockpit::cockpit_terminal_read,
            cockpit::cockpit_terminal_write,
            cockpit::cockpit_terminal_resize,
            cockpit::cockpit_terminal_close
        ])
        .run(context);
    if let Err(error) = result {
        eprintln!("Desktop startup failed: {error}");
        std::process::exit(1);
    }
}
