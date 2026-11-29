//! example-hello, end to end: this client against a real runtime process.
//!
//! Needs Python with the repository's dependencies, so it is ignored by default. CI runs it with
//! `cargo test --locked -p bcd-runtime-client --test round_trip -- --ignored`.

use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, Command, Stdio},
    time::Duration,
};

use bcd_runtime_client::{
    check_parameters, OwnerKey, PluginState, RuntimeClient, RuntimeError, TrustOperation,
};
use serde_json::json;

const PLUGIN: &str = "example-hello";

struct TempRuntime(Child);

impl Drop for TempRuntime {
    fn drop(&mut self) {
        // Closing standard input asks it to shut down; kill only if it does not.
        drop(self.0.stdin.take());
        for _ in 0..100 {
            if matches!(self.0.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = self.0.kill();
    }
}

fn start(home: &std::path::Path, public_key: &str) -> TempRuntime {
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/temp_runtime.py");
    let mut child = Command::new("python")
        .arg(script)
        .arg(home)
        .arg(public_key)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("start the temporary runtime");
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let runtime = TempRuntime(child);
    assert_eq!(line.trim(), "ready");
    runtime
}

#[tokio::test]
#[ignore = "needs Python with the repository dependencies"]
async fn example_hello_review_approve_pause_enable_and_action() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    std::fs::create_dir(&home).unwrap();
    let key = OwnerKey::from_seed([7; 32]);
    let _runtime = start(&home, &key.public_key());
    let client = RuntimeClient::new(home.clone()).unwrap();
    let owner = key.setup(&home);
    assert!(owner.ready);

    let find = || async {
        let list = client.plugins().await.unwrap();
        let plugin = list.plugins.into_iter().find(|p| p.id == PLUGIN).unwrap();
        (list.audience, plugin)
    };

    let (audience, plugin) = find().await;
    assert_eq!(plugin.state, PluginState::Review);
    let review = plugin.candidate.expect("a candidate to review");
    assert!(review.files.iter().all(|file| file.change == "added"));
    let trust = review.trust;

    let approve = key
        .trust_grant(
            &owner.instance,
            &audience,
            PLUGIN,
            TrustOperation::Approve,
            &trust,
        )
        .unwrap();
    client
        .change_trust(PLUGIN, TrustOperation::Approve, &approve)
        .await
        .expect("approve");
    let (_, plugin) = find().await;
    assert_eq!(plugin.state, PluginState::Ready);
    assert_eq!(plugin.views["overview"]["schema"], "bitcadence.view/1");

    client.pause_plugin(PLUGIN).await.expect("pause");
    let (_, plugin) = find().await;
    assert_eq!(plugin.state, PluginState::Paused);
    assert!(plugin.paused_by_owner);

    let enable = key
        .trust_grant(
            &owner.instance,
            &audience,
            PLUGIN,
            TrustOperation::Enable,
            &trust,
        )
        .unwrap();
    client
        .change_trust(PLUGIN, TrustOperation::Enable, &enable)
        .await
        .expect("enable");
    let (_, plugin) = find().await;
    assert_eq!(plugin.state, PluginState::Ready);

    // Non-ASCII and quoting prove both sides sign the same bytes.
    let parameters = BTreeMap::from([("name".to_owned(), json!("Example \"é\" 😀"))]);
    check_parameters(&plugin.actions["greet"], &parameters).unwrap();
    let grant = key
        .action_grant(
            &owner.instance,
            &audience,
            PLUGIN,
            "greet",
            &parameters,
            &trust,
        )
        .unwrap();
    let run = client
        .run_action(PLUGIN, "greet", &parameters, &grant)
        .await
        .expect("run the action");
    let mut outcome = String::new();
    for _ in 0..100 {
        outcome = client.action_result(&run).await.unwrap().outcome;
        if outcome != "admitted" {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(outcome, "ok");
    assert_eq!(
        client
            .run_action(PLUGIN, "greet", &parameters, &grant)
            .await,
        Err(RuntimeError::Rejected),
        "a grant is single use"
    );
}
