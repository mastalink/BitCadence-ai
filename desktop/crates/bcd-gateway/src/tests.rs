use super::*;
use std::{cell::RefCell, net::Ipv4Addr};
use tokio::net::TcpListener;
use tokio_tungstenite::accept_async;

#[test]
fn route_gate_rejects_method_path_and_noncanonical_variants() {
    assert!(endpoint("https://gateway.example", "GET", "/api/jobs").is_ok());
    assert!(endpoint("https://gateway.example", "GET", "/api/agents").is_ok());
    assert!(endpoint("https://gateway.example", "WS", "/ws/broadcast").is_ok());
    for (method, path) in [
        ("POST", "/api/jobs"),
        ("POST", "/api/agents"),
        ("GET", "/api/agents/primary-worker"),
        ("get", "/api/jobs"),
        ("HEAD", "/api/jobs"),
        ("GET", "/api/jobs/"),
        ("GET", "/api/jobs?limit=1"),
        ("GET", "/api/jobs#fragment"),
        ("GET", "/api/%6aobs"),
        ("GET", "/api/jobs%2f"),
        ("GET", "/api/./jobs"),
        ("GET", "/api/admin/../jobs"),
        ("GET", "/api/admin/%2e%2e/jobs"),
        ("GET", "/api\\jobs"),
        ("GET", "//gateway.example/api/jobs"),
        ("GET", "/ws/broadcast"),
        ("WS", "/api/jobs"),
        ("WS", "/ws/%62roadcast"),
    ] {
        assert_eq!(
            endpoint("https://gateway.example", method, path),
            Err(GatewayError::Denied),
            "{method} {path}"
        );
    }
}

#[tokio::test]
async fn changed_credential_reauthenticates_without_forwarding_wire_data() {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server_origin = origin.clone();
    let server = tokio::spawn(async move {
        for expected in ["test-original", "test-rotated"] {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = accept_async(stream).await.unwrap();
            let frame = socket.next().await.unwrap().unwrap();
            let auth: serde_json::Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
            assert_eq!(auth["type"], "authenticate");
            assert!(
                auth["payload"]["token"] == expected,
                "unexpected auth token"
            );
            socket
                .send(Message::Text(
                    r#"{"type":"authenticated","payload":{"success":true}}"#.into(),
                ))
                .await
                .unwrap();
            // Even if upstream supplies credential-like or URL fields, return a fixed enum.
            socket
                .send(Message::Text(
                    format!(r#"{{"type":"event","payload":{{"secret":"{expected}","origin":"{server_origin}"}}}}"#).into(),
                ))
                .await
                .unwrap();
            if expected == "test-original" {
                assert!(matches!(
                    socket.next().await,
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None
                ));
            }
        }
    });
    // Use a scoped server and a native credential source with no access from the renderer.
    let credential = RefCell::new(Credential {
        origin,
        token: "test-original".into(),
    });
    let source = || Ok(credential.borrow().clone());
    let mut events = Events::default();
    let result = events.next_from(source).await.unwrap();
    assert_eq!(serde_json::to_string(&result).unwrap(), r#""activity""#);
    credential.borrow_mut().token = "test-rotated".into();
    let result = events.next_from(source).await.unwrap();
    assert_eq!(serde_json::to_string(&result).unwrap(), r#""activity""#);
    server.await.unwrap();
}
