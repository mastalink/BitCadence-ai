use super::*;
use std::{cell::RefCell, net::Ipv4Addr};
use tokio::net::TcpListener;
use tokio_tungstenite::accept_async;

#[test]
fn route_gate_rejects_method_path_and_noncanonical_variants() {
    assert!(endpoint("https://gateway.example", "GET", "/api/jobs").is_ok());
    assert!(endpoint("https://gateway.example", "GET", "/api/agents").is_ok());
    assert!(endpoint("https://gateway.example", "WS", "/ws/broadcast").is_ok());
    for path in [
        "/api/jobs/approval-view",
        "/api/events",
        "/api/portfolio",
        "/api/helpers",
        "/api/schedules",
        "/api/schedules/calendar",
        "/api/jobs/0f8fad5b-d9cb-469f-a165-70867728950e/events",
    ] {
        assert!(endpoint("https://gateway.example", "GET", path).is_ok());
        assert_eq!(
            endpoint("https://gateway.example", "POST", path),
            Err(GatewayError::Denied)
        );
    }
    for (method, path) in [
        ("POST", "/api/jobs/"),
        ("POST", "/api/agents"),
        ("POST", "/api/helpers/fix"),
        ("GET", "/api/helpers/"),
        ("GET", "/api/portfolio/flags"),
        ("GET", "/api/schedules/calendar?days=1"),
        ("POST", "/api/schedules/example/enabled"),
        ("GET", "/api/agents/primary-worker"),
        ("get", "/api/jobs"),
        ("HEAD", "/api/jobs"),
        ("GET", "/api/jobs/"),
        ("GET", "/api/jobs/0f8fad5b-d9cb-469f-a165-70867728950e/"),
        (
            "GET",
            "/api/jobs/0F8FAD5B-D9CB-469F-A165-70867728950E/events",
        ),
        (
            "GET",
            "/api/jobs/0f8fad5b-d9cb-469f-a165-70867728950e/events/",
        ),
        (
            "GET",
            "/api/jobs/0f8fad5b-d9cb-469f-a165-70867728950e/approve",
        ),
        ("GET", "/api/jobs/not-a-job/events"),
        ("GET", "/api/jobs/../events"),
        (
            "POST",
            "/api/jobs/0f8fad5b-d9cb-469f-a165-70867728950e/cancel",
        ),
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

#[test]
fn projection_matches_the_web_build_and_drops_unlisted_fields() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../tests/fixtures/projection.json")).unwrap();
    let scrub = Scrub { secret: "" };
    for case in fixture["jobs"].as_array().unwrap() {
        let job = serde_json::to_value(scrub.job(&case["wire"])).unwrap();
        assert_eq!(job, case["screen"]);
    }
    for case in fixture["events"].as_array().unwrap() {
        let event = serde_json::to_value(scrub.event(&case["wire"])).unwrap();
        assert_eq!(event, case["screen"]);
    }
}

/// Serve one HTTP response and return the request line and whether the credential was sent.
async fn serve_once(listener: TcpListener, status: &str, body: String) -> (String, bool) {
    serve_response(&listener, status, body).await
}

async fn serve_response(listener: &TcpListener, status: &str, body: String) -> (String, bool) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (mut stream, _) = listener.accept().await.unwrap();
    let mut request = Vec::new();
    let mut chunk = [0u8; 1024];
    while !request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
        let read = stream.read(&mut chunk).await.unwrap();
        assert!(read > 0, "request ended early");
        request.extend_from_slice(&chunk[..read]);
    }
    let request = String::from_utf8(request).unwrap();
    let response = format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(response.as_bytes()).await.unwrap();
    let line = request.lines().next().unwrap().to_owned();
    (line, request.contains("Bearer held-credential-value"))
}

async fn scoped_gateway() -> (TcpListener, Credential) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let credential = Credential {
        origin,
        token: "held-credential-value".into(),
    };
    (listener, credential)
}

#[tokio::test]
async fn reads_are_bounded_gets_that_never_return_the_credential() {
    let (listener, credential) = scoped_gateway().await;
    // A hostile or careless gateway echoes credentials in listed and unlisted fields.
    let body = serde_json::json!([{
        "id": "job",
        "title": "held-credential-value and mco_tok_abc123 here",
        "output_payload": {"progress": "Using held-credential-value now"},
        "auth_token": "held-credential-value",
    }])
    .to_string();
    let server = tokio::spawn(serve_once(listener, "200 OK", body));
    let jobs = Gateway::new()
        .unwrap()
        .jobs_with(&credential)
        .await
        .unwrap();
    let (line, authenticated) = server.await.unwrap();
    assert_eq!(line, "GET /api/jobs?compact=true&limit=500 HTTP/1.1");
    assert!(authenticated);
    let rendered = serde_json::to_string(&jobs).unwrap();
    assert!(!rendered.contains("held-credential-value"), "{rendered}");
    assert!(!rendered.contains("mco_tok_"), "{rendered}");
    assert_eq!(jobs[0].title, "[redacted] and [redacted] here");
    assert_eq!(jobs[0].progress, "");
}

#[tokio::test]
async fn older_gateways_can_list_approvals_via_the_authenticated_board() {
    let (listener, credential) = scoped_gateway().await;
    let server = tokio::spawn(async move {
        let (path, auth) = serve_response(&listener, "404 Not Found", "{}".into()).await;
        assert_eq!(path, "GET /api/jobs/approval-view HTTP/1.1");
        assert!(auth);
        let (path, auth) = serve_response(
            &listener,
            "200 OK",
            serde_json::json!([
                {"id": "later", "status": "needs_approval", "created_at": "2026-12-15"},
                {"id": "running", "status": "in_progress"},
                {"id": "earlier", "status": "needs_approval", "created_at": "2026-12-14"},
            ])
            .to_string(),
        )
        .await;
        assert_eq!(path, "GET /api/jobs?compact=true&limit=500 HTTP/1.1");
        assert!(auth);
    });
    let queue = Gateway::new()
        .unwrap()
        .approvals_with(&credential)
        .await
        .unwrap();
    assert_eq!(
        queue
            .jobs
            .iter()
            .map(|job| job.id.as_str())
            .collect::<Vec<_>>(),
        ["earlier", "later"]
    );
    assert!(!queue.truncated);
    server.await.unwrap();
}

#[tokio::test]
async fn refused_identity_and_failing_gateway_are_told_apart() {
    for (status, expected) in [
        ("401 Unauthorized", GatewayError::Rejected),
        ("403 Forbidden", GatewayError::Rejected),
        ("429 Too Many Requests", GatewayError::Unavailable),
        ("503 Service Unavailable", GatewayError::Unavailable),
        ("302 Found", GatewayError::Unavailable),
    ] {
        let (listener, credential) = scoped_gateway().await;
        let server = tokio::spawn(serve_once(listener, status, "{}".into()));
        let result = Gateway::new().unwrap().approvals_with(&credential).await;
        assert_eq!(result.err(), Some(expected), "{status}");
        server.await.unwrap();
    }
}

#[tokio::test]
async fn a_renderer_job_id_cannot_change_the_path() {
    let gateway = Gateway::new().unwrap();
    for id in ["", "../approval-view", "x/events?limit=1", "%2e%2e"] {
        // Refused before the credential is read.
        assert_eq!(
            gateway.job_events(id).await.err(),
            Some(GatewayError::Denied)
        );
    }
}

#[test]
fn workspace_reads_redact_strings_and_omit_unlisted_fields() {
    let mut response = serde_json::json!({
        "helpers": [{
            "id": "example-worker",
            "name": "Example worker",
            "role": "writer",
            "word": "Ready",
            "doing": "test-credential and mco_tok_example",
            "last_heard": "just now",
            "unlisted": "private field"
        }],
        "problems": []
    });
    workspace::redact(
        &mut response,
        &Scrub {
            secret: "test-credential",
        },
    );
    let projection: workspace::Helpers = serde_json::from_value(response).unwrap();
    assert_eq!(projection.helpers[0].doing, "[redacted] and [redacted]");
    let projected = serde_json::to_value(projection).unwrap();
    assert!(projected["helpers"][0].get("unlisted").is_none());
}
