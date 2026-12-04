#[cfg(windows)]
mod windows;

#[derive(Clone, Copy, serde::Serialize)]
#[cfg(any(windows, test))]
pub struct Measurements {
    pub startup_to_paint_report_ms: f64,
    pub idle_cpu_percent: f64,
    pub hidden_rss_bytes: u64,
    pub open_rss_bytes: u64,
}

#[cfg(any(windows, test))]
impl Measurements {
    pub fn passed(self) -> bool {
        self.startup_to_paint_report_ms <= 1500.0
            && self.idle_cpu_percent <= 0.3
            && self.hidden_rss_bytes <= 60_000_000
            && self.open_rss_bytes <= 250_000_000
    }
}

#[cfg(windows)]
pub use windows::run;

#[cfg(not(windows))]
pub fn run(_: &tauri::AppHandle, _: f64) -> Result<serde_json::Value, String> {
    Err("Desktop budgets require Windows and WebView2".into())
}

#[cfg(test)]
mod tests;
