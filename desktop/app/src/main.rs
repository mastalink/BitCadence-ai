#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![deny(unsafe_code)]

mod cockpit;
mod confirm;
mod inventory;
mod machine;
mod plugins;
mod shell;

use std::{
    io::{self, Write},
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

impl NativeClients {
    fn gateway(&self) -> Result<&Gateway, GatewayError> {
        self.gateway.as_ref().map_err(|error| *error)
    }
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
    let mut events = clients
        .events
        .try_lock()
        .map_err(|_| GatewayError::Unavailable)?;
    events.next_event().await
}

struct SelfTest {
    started: Instant,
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

    let result = serde_json::json!({
        "ok": true,
        "first_paint_ms": first_paint_ms,
        "first_contentful_paint_ms": first_contentful_paint_ms,
        "startup_to_paint_report_ms": test.started.elapsed().as_secs_f64() * 1000.0,
        "runtime_state": "offline",
        "offline_visible": offline_visible
    });
    if let Err(error) = writeln!(io::stdout().lock(), "{result}") {
        app.exit(1);
        return Err(error.to_string());
    }
    app.exit(0);
    Ok(false)
}

fn main() {
    let started = Instant::now();
    let args: Vec<String> = std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let self_test = args.len() == 2 && args[1] == "--self-test";
    let launch_route = shell::link_from_args(&args);
    let mut builder = tauri::Builder::default();
    if !self_test {
        // First plugin: a second launch (including a deep link) hands over to the running window and exits.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _| {
            match shell::link_from_args(&args) {
                Some(route) => shell::open(app, route),
                None => shell::show_main(app),
            }
        }));
    }
    let result = builder
        .manage(self_test.then_some(SelfTest { started }))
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
            if !self_test {
                // The window works without a tray, so a tray failure is reported and not fatal.
                if let Err(error) = shell::install_tray(app.handle()) {
                    eprintln!("Tray icon unavailable: {error}");
                }
            }
            let mco_home = app
                .path()
                .home_dir()
                .map(|home| home.join(".mco"))
                .map_err(|_| RuntimeError::Offline);
            app.manage(plugins::Plugins::new(mco_home.clone()));
            let runtime = if self_test {
                Err(RuntimeError::Offline)
            } else {
                mco_home.and_then(RuntimeClient::new)
            };
            app.manage(NativeClients {
                gateway: Gateway::new(),
                events: Mutex::new(Events::default()),
                runtime,
                machine_control: Mutex::default(),
            });
            if self_test {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(20));
                    eprintln!("Timed out waiting for the offline screen to paint");
                    handle.exit(1);
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            report_first_paint,
            runtime_status,
            machine::machine_overview,
            machine::machine_inventory,
            machine::machine_control,
            gateway_jobs,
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
        .run(tauri::generate_context!());
    if let Err(error) = result {
        eprintln!("Desktop startup failed: {error}");
        std::process::exit(1);
    }
}
