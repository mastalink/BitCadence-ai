use super::*;

fn exercise<T: DeserializeOwned>(name: &str, seed: &[u8]) {
    assert!(decode::<T>(seed).is_ok(), "{name}: bad seed");
    let mut state = 1_u32;
    let mut next = || {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        (state >> 16) as usize
    };
    let mut rejected = 0;
    for case in 0..512 {
        let mut sample = seed.to_vec();
        for _ in 0..case % 6 + 1 {
            let offset = next() % sample.len();
            match next() % 3 {
                0 => sample[offset] = next() as u8,
                1 if sample.len() > 1 => {
                    sample.remove(offset);
                }
                _ => sample.insert(offset, next() as u8),
            }
        }
        match decode::<T>(&sample) {
            Ok(_) => {}
            Err(GatewayError::InvalidResponse) => rejected += 1,
            Err(error) => panic!("{name}: case {case} returned {error:?}"),
        }
    }
    assert!(rejected > 0, "{name}: no rejected documents");
}

#[test]
fn gateway_decoders_accept_or_reject_mutated_documents() {
    exercise::<Vec<Value>>(
        "job and event lists",
        br#"[{"id":"example","title":"Example"}]"#,
    );
    exercise::<ApprovalView>("approvals", br#"{"jobs":[],"truncated":false}"#);
    exercise::<Vec<AgentPresence>>("agents", b"[]");
    exercise::<workspace::Portfolio>("portfolio", br#"{"configured":true,"projects":[],"flags":[],"queues":{"cpu":{"running":[],"pending":[]},"gpu":{"available":false}}}"#);
    exercise::<workspace::Helpers>("helpers", br#"{"helpers":[],"problems":[]}"#);
    exercise::<workspace::Schedules>(
        "schedules",
        br#"{"schedules":[],"timezone":"UTC","problem":""}"#,
    );
    exercise::<workspace::Calendar>(
        "calendar",
        br#"{"start":"2026-01-01","days":7,"occurrences":[],"truncated":false}"#,
    );
    exercise::<Frame>(
        "authentication frame",
        br#"{"type":"authenticated","payload":{"success":true}}"#,
    );
    exercise::<EventHeader>("activity frame", br#"{"type":"event"}"#);
}
