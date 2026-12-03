use std::path::PathBuf;
use std::process::Command;

fn vectors() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/vectors/audit_chain")
}

#[test]
fn directory_checks_all_rs01_vectors() {
    let output = Command::new(env!("CARGO_BIN_EXE_bcd-verify"))
        .arg(vectors())
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    let rows = String::from_utf8(output.stdout).unwrap();
    assert!(rows.contains("checkpoint_head_differs"));
    assert!(rows.contains("numbers_floats"));
    assert!(rows.contains("wrong_key"));
}

#[test]
fn broken_chain_reports_the_first_event_and_truncation_is_usage() {
    let path = std::env::temp_dir().join(format!("bcd-verify-test-{}.json", std::process::id()));
    let cli = |path: &PathBuf| {
        Command::new(env!("CARGO_BIN_EXE_bcd-verify"))
            .arg(path)
            .output()
            .unwrap()
    };
    let body = r#"{"format":"bitcadence.audit-chain","version":1,"job_id":"example","events":[{"prev_hash":"incorrect"}]}"#;
    std::fs::write(&path, body).unwrap();
    let output = cli(&path);
    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8(output.stdout)
        .unwrap()
        .contains("\"broken_at\":1"));
    std::fs::write(&path, &body[..body.len() - 1]).unwrap();
    let output = cli(&path);
    std::fs::remove_file(&path).unwrap();
    assert_eq!(output.status.code(), Some(2));
}

#[test]
fn foreign_job_id_warns_without_changing_the_verdict() {
    let source = std::fs::read(vectors().join("valid_single.json")).unwrap();
    let vector: serde_json::Value = serde_json::from_slice(&source).unwrap();
    let mut export = vector["export"].clone();
    let path = std::env::temp_dir().join(format!("bcd-verify-job-{}.json", std::process::id()));
    let cli = |export: &serde_json::Value| {
        std::fs::write(&path, export.to_string()).unwrap();
        Command::new(env!("CARGO_BIN_EXE_bcd-verify"))
            .arg(&path)
            .output()
            .unwrap()
    };
    let matching = cli(&export);
    export["job_id"] = "another-job".into();
    let foreign = cli(&export);
    std::fs::remove_file(&path).unwrap();
    assert_eq!(matching.status.code(), Some(0), "{matching:?}");
    assert!(matching.stderr.is_empty(), "{matching:?}");
    assert_eq!(foreign.status.code(), Some(0), "{foreign:?}");
    assert!(String::from_utf8(foreign.stderr)
        .unwrap()
        .contains("does not check job identity"));
}
