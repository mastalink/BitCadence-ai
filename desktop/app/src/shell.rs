//! Shell integration: deep links, tray, native notifications.
//!
//! The webview can only ask for fixed things: wait for the next navigation, show one of a closed set of
//! notifications, and turn three per-user preferences on or off. It supplies no text, URL, path or command.

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};
use tokio::sync::{mpsc, Mutex};

pub const SCHEME: &str = "bitcadence";
const MAX_LINK: usize = 128;
const NAVIGATION_WAIT: Duration = Duration::from_secs(5);
const MAIN_WINDOW: &str = "main";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Page {
    Now,
    Jobs,
    Approvals,
    Activity,
    Machine,
    Workspaces,
    Agents,
    Connections,
    Cockpit,
    Settings,
}

impl Page {
    fn parse(name: &str) -> Option<Self> {
        match name {
            "now" => Some(Self::Now),
            "jobs" => Some(Self::Jobs),
            "approvals" => Some(Self::Approvals),
            "activity" => Some(Self::Activity),
            "machine" => Some(Self::Machine),
            "workspaces" => Some(Self::Workspaces),
            "agents" => Some(Self::Agents),
            "connections" => Some(Self::Connections),
            "cockpit" => Some(Self::Cockpit),
            "settings" => Some(Self::Settings),
            _ => None,
        }
    }
}

/// Where the webview should go. A route only ever shows a screen; it cannot approve or change anything.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Route {
    pub page: Page,
    pub job_id: Option<String>,
}

/// Accepts `bitcadence://open/<page>` and `bitcadence://{jobs|approvals}/<job uuid>`, nothing else.
pub fn parse_link(link: &str) -> Option<Route> {
    if link.len() > MAX_LINK {
        return None;
    }
    let rest = link.strip_prefix(SCHEME)?.strip_prefix("://")?;
    // Windows and some browsers add one trailing slash.
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (target, value) = rest.split_once('/')?;
    if target == "open" {
        return Page::parse(value).map(|page| Route { page, job_id: None });
    }
    let page = Page::parse(target).filter(|page| matches!(page, Page::Jobs | Page::Approvals))?;
    is_uuid(value).then(|| Route {
        page,
        job_id: Some(value.to_ascii_lowercase()),
    })
}

fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

/// The OS starts a link as `<exe> "<link>"`. Anything with extra arguments is not a link launch.
pub fn link_from_args(args: &[String]) -> Option<Route> {
    match args {
        [_, link] => parse_link(link),
        _ => None,
    }
}

pub struct Navigation {
    sender: mpsc::Sender<Route>,
    receiver: Mutex<mpsc::Receiver<Route>>,
}

impl Default for Navigation {
    fn default() -> Self {
        let (sender, receiver) = mpsc::channel(8);
        Self {
            sender,
            receiver: Mutex::new(receiver),
        }
    }
}

impl Navigation {
    /// A full queue drops the newest request: navigation is a convenience, never a record.
    pub fn push(&self, route: Route) {
        let _ = self.sender.try_send(route);
    }

    async fn next(&self, wait: Duration) -> Result<Option<Route>, ShellError> {
        let mut receiver = self.receiver.try_lock().map_err(|_| ShellError::Busy)?;
        Ok(tokio::time::timeout(wait, receiver.recv())
            .await
            .ok()
            .flatten())
    }
}

#[derive(Default)]
pub struct CloseToTray(AtomicBool);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ShellError {
    Busy,
    Unsupported,
    Failed,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Notice {
    RuntimeConnected,
    RuntimeDisconnected,
    StopActive,
    Maintenance,
    Test,
}

impl Notice {
    /// All notification text lives here, so the webview cannot put words in the owner's notifications.
    pub fn text(self) -> (&'static str, &'static str) {
        match self {
            Self::RuntimeConnected => ("Runtime connected", "The desktop can see the runtime."),
            Self::RuntimeDisconnected => (
                "Runtime offline",
                "The desktop lost contact with the runtime.",
            ),
            Self::StopActive => ("Stop is on", "Work is paused until stop is cleared."),
            Self::Maintenance => (
                "Maintenance",
                "The runtime is in maintenance. Work is held.",
            ),
            Self::Test => ("BitCadence", "Notifications are working."),
        }
    }
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct Integrations {
    pub links: bool,
    pub notifications: bool,
}

#[tauri::command]
pub async fn next_navigation(
    navigation: tauri::State<'_, Navigation>,
) -> Result<Option<Route>, ShellError> {
    navigation.next(NAVIGATION_WAIT).await
}

#[tauri::command]
pub fn notify(app: AppHandle, kind: Notice) -> Result<(), ShellError> {
    os::notify(&app.config().identifier, kind)
}

#[tauri::command]
pub fn integration_status(app: AppHandle) -> Result<Integrations, ShellError> {
    os::status(&app.config().identifier)
}

#[tauri::command]
pub fn set_link_handler(enabled: bool) -> Result<(), ShellError> {
    os::set_link_handler(enabled)
}

#[tauri::command]
pub fn set_native_notifications(app: AppHandle, enabled: bool) -> Result<(), ShellError> {
    os::set_notifications(&app.config().identifier, enabled)
}

#[tauri::command]
pub fn set_close_to_tray(state: tauri::State<'_, CloseToTray>, enabled: bool) {
    state.0.store(enabled, Ordering::Relaxed);
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

pub fn open(app: &AppHandle, route: Route) {
    app.state::<Navigation>().push(route);
    show_main(app);
}

/// Closing the main window hides it only when the owner chose that; otherwise the app exits as before.
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == MAIN_WINDOW
            && window.state::<CloseToTray>().0.load(Ordering::Relaxed)
            && window.hide().is_ok()
        {
            api.prevent_close();
        }
    }
}

pub fn install_tray(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    let menu = Menu::with_items(
        app,
        &[
            &item("workspaces", "Open BitCadence")?,
            &item("agents", "Agents")?,
            &item("approvals", "Approvals")?,
            &item("settings", "Settings")?,
            // Quits this window only. The runtime is independent of every client.
            &item("quit", "Quit desktop")?,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("BitCadence Desktop")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => app.exit(0),
            name => {
                if let Some(page) = Page::parse(name) {
                    open(app, Route { page, job_id: None });
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Per-user registration only (`HKCU`). Each entry is created when the owner turns the feature on.
#[cfg(windows)]
mod os {
    use super::{Integrations, Notice, ShellError, SCHEME};
    use windows_registry::CURRENT_USER;

    const CLASSES: &str = r"Software\Classes";
    const DISPLAY_NAME: &str = "BitCadence Desktop";

    fn failed<E>(_: E) -> ShellError {
        ShellError::Failed
    }

    fn command_line() -> Result<String, ShellError> {
        let exe = std::env::current_exe().map_err(failed)?;
        Ok(format!("\"{}\" \"%1\"", exe.display()))
    }

    fn notification_key(identifier: &str) -> String {
        format!(r"{CLASSES}\AppUserModelId\{identifier}")
    }

    /// True only when the handler under `key` starts this executable.
    pub(super) fn link_points_here(key: &str, command: &str) -> bool {
        CURRENT_USER
            .open(format!(r"{key}\shell\open\command"))
            .and_then(|key| key.get_string(""))
            .is_ok_and(|current| current == command)
    }

    pub(super) fn write_link(key: &str, command: &str) -> Result<(), ShellError> {
        let root = CURRENT_USER.create(key).map_err(failed)?;
        root.set_string("", "URL:BitCadence").map_err(failed)?;
        root.set_string("URL Protocol", "").map_err(failed)?;
        CURRENT_USER
            .create(format!(r"{key}\shell\open\command"))
            .map_err(failed)?
            .set_string("", command)
            .map_err(failed)
    }

    /// Leaves a handler that another installation registered.
    pub(super) fn remove_link(key: &str, command: &str) -> Result<(), ShellError> {
        if link_points_here(key, command) {
            CURRENT_USER.remove_tree(key).map_err(failed)?;
        }
        Ok(())
    }

    pub fn status(identifier: &str) -> Result<Integrations, ShellError> {
        Ok(Integrations {
            links: link_points_here(&format!(r"{CLASSES}\{SCHEME}"), &command_line()?),
            notifications: CURRENT_USER.open(notification_key(identifier)).is_ok(),
        })
    }

    pub fn set_link_handler(enabled: bool) -> Result<(), ShellError> {
        let key = format!(r"{CLASSES}\{SCHEME}");
        let command = command_line()?;
        if enabled {
            write_link(&key, &command)
        } else {
            remove_link(&key, &command)
        }
    }

    pub fn set_notifications(identifier: &str, enabled: bool) -> Result<(), ShellError> {
        let key = notification_key(identifier);
        if enabled {
            CURRENT_USER
                .create(&key)
                .map_err(failed)?
                .set_string("DisplayName", DISPLAY_NAME)
                .map_err(failed)
        } else if CURRENT_USER.open(&key).is_ok() {
            CURRENT_USER.remove_tree(&key).map_err(failed)
        } else {
            Ok(())
        }
    }

    pub fn notify(identifier: &str, kind: Notice) -> Result<(), ShellError> {
        if CURRENT_USER.open(notification_key(identifier)).is_err() {
            return Err(ShellError::Unsupported);
        }
        let (title, body) = kind.text();
        tauri_winrt_notification::Toast::new(identifier)
            .title(title)
            .text1(body)
            .show()
            .map_err(failed)
    }
}

#[cfg(not(windows))]
mod os {
    use super::{Integrations, Notice, ShellError};

    pub fn status(_: &str) -> Result<Integrations, ShellError> {
        Err(ShellError::Unsupported)
    }

    pub fn set_link_handler(_: bool) -> Result<(), ShellError> {
        Err(ShellError::Unsupported)
    }

    pub fn set_notifications(_: &str, _: bool) -> Result<(), ShellError> {
        Err(ShellError::Unsupported)
    }

    pub fn notify(_: &str, kind: Notice) -> Result<(), ShellError> {
        let _ = kind.text();
        Err(ShellError::Unsupported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

    fn route(page: Page, job_id: Option<&str>) -> Option<Route> {
        Some(Route {
            page,
            job_id: job_id.map(str::to_owned),
        })
    }

    #[test]
    fn links_open_known_screens_and_jobs() {
        assert_eq!(parse_link("bitcadence://open/now"), route(Page::Now, None));
        assert_eq!(
            parse_link("bitcadence://open/machine"),
            route(Page::Machine, None)
        );
        assert_eq!(
            parse_link("bitcadence://open/settings/"),
            route(Page::Settings, None)
        );
        assert_eq!(
            parse_link(&format!("bitcadence://jobs/{ID}")),
            route(Page::Jobs, Some(ID))
        );
        assert_eq!(
            parse_link(&format!(
                "bitcadence://approvals/{}",
                ID.to_ascii_uppercase()
            )),
            route(Page::Approvals, Some(ID))
        );
    }

    #[test]
    fn links_reject_everything_else() {
        for link in [
            "",
            "bitcadence:",
            "bitcadence://",
            "bitcadence://open",
            "bitcadence://open/",
            "bitcadence://open/admin",
            "bitcadence://open/now//",
            "bitcadence://open/now?x=1",
            "bitcadence://open/now#x",
            "bitcadence://open/now/../settings",
            "bitcadence://jobs/not-a-job",
            "bitcadence://approve/0f8fad5b-d9cb-469f-a165-70867728950e",
            "bitcadence://settings/0f8fad5b-d9cb-469f-a165-70867728950e",
            "bitcadence://jobs/0f8fad5b-d9cb-469f-a165-70867728950e/approve",
            "bitcadence://jobs/0f8fad5bxd9cb-469f-a165-70867728950e",
            "BitCadence://open/now",
            "https://gateway.example/open/now",
            "bitcadence://open/now\" --self-test \"",
        ] {
            assert_eq!(parse_link(link), None, "{link}");
        }
        assert_eq!(
            parse_link(&format!("bitcadence://open/{}", "a".repeat(200))),
            None
        );
    }

    #[test]
    fn only_a_single_argument_is_a_link_launch() {
        let args = |items: &[&str]| {
            items
                .iter()
                .map(|item| item.to_string())
                .collect::<Vec<_>>()
        };
        assert!(link_from_args(&args(&["app", "bitcadence://open/jobs"])).is_some());
        assert!(link_from_args(&args(&["app"])).is_none());
        assert!(link_from_args(&args(&["app", "bitcadence://open/jobs", "--self-test"])).is_none());
    }

    #[tokio::test]
    async fn navigation_is_delivered_once_and_waits_otherwise() {
        let navigation = Navigation::default();
        let wait = Duration::from_millis(10);
        assert_eq!(navigation.next(wait).await, Ok(None));
        let wanted = Route {
            page: Page::Jobs,
            job_id: None,
        };
        navigation.push(wanted.clone());
        assert_eq!(navigation.next(wait).await, Ok(Some(wanted)));
        assert_eq!(navigation.next(wait).await, Ok(None));
    }

    #[test]
    fn notices_are_a_closed_set() {
        assert!(serde_json::from_str::<Notice>("\"stop_active\"").is_ok());
        assert!(serde_json::from_str::<Notice>("\"anything else\"").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn link_registration_round_trips_and_keeps_foreign_handlers() {
        use windows_registry::CURRENT_USER;
        // A throwaway key: the test never touches the real scheme registration.
        let key = format!(r"Software\BitCadenceTest-{}", std::process::id());
        let ours = "\"ours.exe\" \"%1\"";
        os::write_link(&key, ours).unwrap();
        assert!(os::link_points_here(&key, ours));
        os::remove_link(&key, "\"other.exe\" \"%1\"").unwrap();
        assert!(os::link_points_here(&key, ours));
        os::remove_link(&key, ours).unwrap();
        assert!(CURRENT_USER.open(&key).is_err());
    }
}
