//! Fixed read-only probes. No worker session ids, user keystrokes or arbitrary commands.
use super::{save_sample, Limit, Quota};
use chrono::{Datelike, Local, NaiveDateTime, TimeZone};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    process::Stdio,
    time::{Duration, Instant},
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

fn now() -> u64 {
    chrono::Utc::now().timestamp() as u64
}
fn sample(weekly: Option<Limit>, five_hour: Option<Limit>) -> Option<Quota> {
    (weekly.is_some() || five_hour.is_some()).then(|| Quota {
        weekly,
        five_hour,
        checked: now(),
        ..Quota::default()
    })
}
fn used(percent: &Value, reset: Option<u64>) -> Option<Limit> {
    let n = percent.as_f64()?;
    if !(0.0..=100.).contains(&n) {
        return None;
    }
    Some(Limit {
        remaining: (100. - n).floor() as u8,
        reset,
        reported: false,
    })
}
fn codex_sample(v: &Value) -> Option<Quota> {
    let v = v
        .pointer("/rateLimitsByLimitId/codex")
        .unwrap_or(&v["rateLimits"]);
    let pick = |mins: u64| {
        ["primary", "secondary"].iter().find_map(|k| {
            let w = &v[*k];
            if w["windowDurationMins"].as_u64() != Some(mins) {
                return None;
            }
            used(&w["usedPercent"], w["resetsAt"].as_u64())
        })
    };
    sample(pick(10080), pick(300))
}
async fn codex() -> Option<Quota> {
    let mut child = tokio::process::Command::new(crate::agents::executable("Codex")?)
        .arg("app-server")
        .creation_flags(0x08000000)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut input = child.stdin.take()?;
    let mut output = BufReader::new(child.stdout.take()?).lines();
    let init = json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"overture","version":"1.0","title":"Overture"}}});
    input.write_all(format!("{init}\n").as_bytes()).await.ok()?;
    for _ in 0..32 {
        let line = output.next_line().await.ok()??;
        let msg: Value = serde_json::from_str(&line).ok()?;
        match msg["id"].as_u64(){
            Some(1) if msg.get("result").is_some()=>input.write_all(b"{\"method\":\"initialized\"}\n{\"id\":2,\"method\":\"account/rateLimits/read\",\"params\":null}\n").await.ok()?,
            Some(2)=>return codex_sample(&msg["result"]),
            _=>()
        }
    }
    None
}
async fn claude() -> Option<Quota> {
    let path = PathBuf::from(std::env::var_os("USERPROFILE")?).join(".claude/.credentials.json");
    let creds: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let auth = &creds["claudeAiOauth"];
    if auth["expiresAt"].as_u64()? / 1000 <= now() {
        return None;
    }
    let data: Value = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .https_only(true)
        .timeout(Duration::from_secs(8))
        .build()
        .ok()?
        .get("https://api.anthropic.com/api/oauth/usage")
        .header("anthropic-beta", "oauth-2025-04-20")
        .bearer_auth(auth["accessToken"].as_str()?)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    let pick = |k: &str| {
        let w = &data[k];
        used(
            &w["utilization"],
            w["resets_at"]
                .as_str()
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .and_then(|s| s.timestamp().try_into().ok()),
        )
    };
    sample(pick("seven_day"), pick("five_hour"))
}
fn grok_sample(screen: &str) -> Option<Quota> {
    let caps=regex::Regex::new(r"(?i)Weekly limit \([^)]+\)[^%]{0,110}?\b(\d{1,3})%.{0,90}?Resets:\s*(\w+ \d+),? (\d\d?:\d\d)(?:\s*([ap]m))?").ok()?.captures(screen)?;
    let remaining = caps[1].parse::<u8>().ok()?;
    if remaining > 100 {
        return None;
    }
    let local = Local::now();
    let stamp = format!(
        "{} {}{}",
        &caps[2],
        &caps[3],
        caps.get(4).map_or("", |s| s.as_str())
    );
    let fmt = if caps.get(4).is_some() {
        "%Y %B %d %I:%M%p"
    } else {
        "%Y %B %d %H:%M"
    };
    let reset = [local.year(), local.year() + 1]
        .into_iter()
        .filter_map(|year| {
            let t = NaiveDateTime::parse_from_str(&format!("{year} {stamp}"), fmt).ok()?;
            let secs = Local.from_local_datetime(&t).single()?.timestamp();
            (secs >= local.timestamp() - 60 && secs <= local.timestamp() + 8 * 86400)
                .then_some(secs as u64)
        })
        .next()?;
    sample(
        Some(Limit {
            remaining,
            reset: Some(reset),
            reported: true,
        }),
        None,
    )
}
fn grok() -> Option<Quota> {
    let exe = crate::agents::executable("Grok")?;
    let dir = std::env::temp_dir().join(format!("overture-meter-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir).ok()?;
    let result = (|| {
        let pty = bcd_cockpit::Pty::workspace(&exe, &dir).ok()?;
        let mut parser = vt100::Parser::new(30, 100, 0);
        let start = Instant::now();
        let mut sent = false;
        let mut trust = false;
        let mut size = 0;
        while start.elapsed() < Duration::from_secs(24) && size < 2_000_000 {
            let b = pty.read().ok()?;
            size += b.len();
            parser.process(&b);
            let screen = parser
                .screen()
                .contents()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let low = screen.to_lowercase();

            if low.contains("choose how to log in")
                || low.contains("authentication required")
                || low.contains("not logged in")
            {
                break;
            }
            if low.contains("trust") && low.contains("yes, proceed y") {
                // Only the new, empty, single-use meter directory. Never accept other prompts.
                if !trust
                    && start.elapsed() > Duration::from_secs(2)
                    && !sent
                    && low.contains("do you trust")
                    && std::fs::read_dir(&dir).ok()?.next().is_none()
                {
                    pty.write(b"y").ok()?;
                    trust = true;
                }
                continue;
            }
            if sent {
                if low.contains("resets:") {
                    if let Some(value) = grok_sample(&screen) {
                        return Some(value);
                    }
                }
            } else if !low.contains("trust")
                && (low.contains("grok build")
                    || low.contains("ask grok")
                    || screen.contains('❯')
                    || screen.contains('›'))
                && start.elapsed() > Duration::from_secs(5)
            {
                pty.write(b"/usage\r").ok()?;
                sent = true;
            }
        }
        None
    })();
    let _ = std::fs::remove_dir(dir);
    result
}
async fn refresh() {
    let (c, a, g) = tokio::join!(
        tokio::time::timeout(Duration::from_secs(12), codex()),
        claude(),
        tokio::task::spawn_blocking(grok)
    );
    for (name, value) in [
        ("codex", c.ok().flatten()),
        ("claude", a),
        ("grok", g.ok().flatten()),
    ] {
        if let Some(value) = value {
            save_sample(name, value)
        }
    }
}
pub(super) fn start(app: tauri::AppHandle) {
    use tauri::Manager;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(8)).await;
        loop {
            if crate::agents::check_runtime(&app.state::<crate::NativeClients>())
                .await
                .is_ok()
            {
                refresh().await;
            }
            tokio::time::sleep(Duration::from_secs(900)).await;
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn counters() {
        let q=codex_sample(&json!({"rateLimits":{"secondary":{"usedPercent":73,"windowDurationMins":300,"resetsAt":100}}})).unwrap();
        assert_eq!(q.five_hour.unwrap().remaining, 27);
        assert!(q.weekly.is_none());
        assert!(used(&json!(101), None).is_none());
        assert!(grok_sample("Weekly limit (all) 77%").is_none());
        let d = Local::now() + chrono::Duration::days(1);
        let s = format!(
            "Weekly limit (all) 77% Resets: {}",
            d.format("%B %d, %H:%M")
        );
        assert!(grok_sample(&s).unwrap().weekly.unwrap().reported);
    }
    #[tokio::test]
    #[ignore = "live account counters only"]
    async fn live_readings() {
        assert!(tokio::task::spawn_blocking(grok).await.unwrap().is_some());
    }
}
