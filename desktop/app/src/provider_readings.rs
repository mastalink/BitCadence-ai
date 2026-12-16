//! Quotas with no interactive prompt (Mac board reports and Via permits).
//! No commands are launched. No file paths or URLs are accepted from a webview.
use super::{Limit, Quota};
use std::{
    collections::HashMap,
    path::Path,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Mutex;

const MAC_JOB: &str = "f24140a9-7b11-410e-bc6f-5b34bd2b383d";
type Readings = HashMap<String, Quota>;
static CACHE: Mutex<Option<(Instant, Readings)>> = Mutex::const_new(None);

pub(super) async fn read() -> Readings {
    let mut cache = CACHE.lock().await;
    if let Some((at, rows)) = cache.as_ref() {
        if at.elapsed() < Duration::from_secs(60) {
            return rows.clone();
        }
    }
    let Some(home) = std::env::var_os("USERPROFILE") else {
        return Readings::new();
    };
    let base = Path::new(&home).join(".mco");
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let db = base.join("local.db");
    let (mac, permit) = tokio::join!(
        tokio::task::spawn_blocking(move || board(&db, now)),
        tokio::time::timeout(Duration::from_secs(3), via(now)),
    );
    let mut rows = mac.ok().and_then(Result::ok).unwrap_or_default();
    if let Ok(Some(value)) = permit {
        rows.insert("via-retrieval-beast".into(), value);
    }
    *cache = Some((Instant::now(), rows.clone()));
    rows
}

#[derive(serde::Deserialize)]
struct Report {
    worker: String,
    checked: u64,
    weekly: Option<Counter>,
    five_hour: Option<Counter>,
}
#[derive(serde::Deserialize)]
struct Counter {
    remaining: Option<u8>,
    reset: Option<u64>,
}

fn meter(counter: Option<Counter>) -> Option<Limit> {
    let c = counter?;
    let left = c.remaining.filter(|n| *n <= 100)?;
    Some(Limit {
        remaining: left,
        reset: c.reset.filter(|t| *t < 4102444800),
        reported: false,
    })
}

fn board(path: &Path, now: u64) -> rusqlite::Result<Readings> {
    let db =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_millis(200))?;
    let mut stmt = db.prepare(
        "SELECT json_extract(data,'$.body'), unixepoch(json_extract(data,'$.created_at'))
        FROM agent_exchanges WHERE json_extract(data,'$.author_instance_id')='codex-mac'
        AND json_extract(data,'$.kind')='handoff' AND json_extract(data,'$.job_id')=?1
        ORDER BY json_extract(data,'$.created_at') DESC LIMIT 32",
    )?;
    let mut rows = Readings::new();
    for (body, ts) in stmt
        .query_map([MAC_JOB], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, u64>(1)?))
        })?
        .flatten()
    {
        let Ok(m) = serde_json::from_str::<Report>(&body) else {
            continue;
        };
        if !matches!(m.worker.as_str(), "codex-mac" | "antigravity-mac")
            || m.checked.abs_diff(ts) > 300
            || ts > now + 120
        {
            continue;
        }
        let weekly = meter(m.weekly);
        let five_hour = meter(m.five_hour);
        if weekly.is_none() && five_hour.is_none() {
            continue;
        }
        let expired = [&weekly, &five_hour].iter().any(|c| {
            c.as_ref()
                .and_then(|item| item.reset)
                .is_some_and(|r| r <= now)
        });
        rows.entry(m.worker).or_insert(Quota {
            checked: ts.min(m.checked),
            weekly,
            five_hour,
            unavailable: expired || now.saturating_sub(ts) > 4500,
            remote: true,
            ..Default::default()
        });
    }
    Ok(rows)
}

async fn via(now: u64) -> Option<Quota> {
    let text = std::fs::read_to_string(r"C:\AI\via-runtime\secrets\dispatcher-db.env").ok()?;
    let uri = text.lines().find_map(|s| s.strip_prefix("DATABASE_URL="))?;
    let mut config = uri.parse::<tokio_postgres::Config>().ok()?;
    if config.get_hosts().len() != 1
        || !matches!(&config.get_hosts()[0],tokio_postgres::config::Host::Tcp(s) if matches!(s.as_str(),"localhost"|"127.0.0.1"|"::1"))
    {
        return None;
    }
    config.options("-c default_transaction_read_only=on -c statement_timeout=1800");
    let (client, connection) = config.connect(tokio_postgres::NoTls).await.ok()?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    let r=client.query_one("WITH limits AS (SELECT greatest(next_allowed_at,cooldown_until) AS ready FROM publisher_permits)
        SELECT count(*)::int, count(*) FILTER (WHERE ready<=now())::int,
        floor(extract(epoch FROM min(ready) FILTER(WHERE ready>now())))::bigint FROM limits",&[]).await.ok()?;
    Some(Quota {
        checked: now,
        total: r.try_get(0).ok(),
        available: r.try_get(1).ok(),
        next_permit: r.try_get(2).ok()?,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    #[ignore = "local read-only integration check"]
    async fn live_readings() {
        let rows = super::read().await;
        for id in ["codex-mac", "antigravity-mac", "via-retrieval-beast"] {
            let row = &rows[id];
            println!("{} {}", id, serde_json::to_string(row).unwrap());
        }
    }
}
