use std::io::Cursor;
use std::path::Path;

use bcd_verify::{verify, Reason};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;

fn fixture(name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../tests/vectors/audit_chain")
        .join(format!("{name}.json"));
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

fn verify_json(value: Value, key: Option<&str>) -> bcd_verify::Report {
    verify(Cursor::new(value.to_string()), key.map(str::as_bytes)).unwrap()
}

#[test]
fn historical_checkpoint_uses_its_own_event_head() {
    let vector = fixture("valid_signed");
    let key = vector["hmac_key"].as_str().unwrap();
    let mut export = vector["export"].clone();
    let content = json!({
        "count": 1,
        "head_hash": export["events"][0]["hash"],
        "job_id": export["job_id"],
    });
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).unwrap();
    mac.update(content.to_string().as_bytes());
    export["checkpoint"] = content;
    export["checkpoint"]["signature"] = json!(hex::encode(mac.finalize().into_bytes()));
    let report = verify_json(export, Some(key));
    assert!(report.ok);
    assert!(report.chains[0].verdict.count > 1);
}

#[test]
fn evidence_packs_keep_interleaved_job_chains_independent() {
    let vector = fixture("valid_chain");
    let mut rows = vector["export"]["events"].as_array().unwrap().clone();
    let other = json!({"job_id":"another-job","prev_hash":"bad"});
    rows.insert(1, other);
    let audit_trail = json!({"audit_events": rows,"decision_history":[]});
    let raw = verify_json(audit_trail.clone(), None);
    let pack = verify_json(
        json!({"files": [
            {"filename":"cover.pdf","base64":"unused"},
            {"filename":"audit-trail.json","text":audit_trail.to_string()}
        ]}),
        None,
    );
    assert_eq!(
        serde_json::to_value(&raw).unwrap(),
        serde_json::to_value(&pack).unwrap()
    );
    assert!(!pack.ok);
    assert_eq!(pack.first_bad_event, Some(2));
    assert_eq!(pack.chains[0].verdict.broken_at, Some(1));
    assert_eq!(
        pack.chains[0].verdict.reason,
        Some(Reason::PrevHashMismatch)
    );
    assert!(pack.chains[1].verdict.ok);
}

#[test]
fn unreadable_json_is_distinct_from_a_broken_chain() {
    let invalid_details = [
        r#"{"a":true,"\u0061":false}"#,
        r#"{"nested":[1e999]}"#,
        r#""\ud800""#,
        "NaN",
        "[01]",
    ];
    for detail in invalid_details {
        let text = format!(
            r#"{{"format":"bitcadence.audit-chain","version":1,"job_id":"sample","events":[{{"detail":{detail}}}]}}"#
        );
        assert!(verify(Cursor::new(text), None).is_err(), "{detail}");
    }
}
