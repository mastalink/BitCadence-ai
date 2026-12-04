use super::Measurements;

#[test]
fn exact_limits_pass() {
    let at_limit = Measurements {
        startup_to_paint_report_ms: 1500.0,
        idle_cpu_percent: 0.3,
        hidden_rss_bytes: 60_000_000,
        open_rss_bytes: 250_000_000,
    };
    assert!(at_limit.passed());
    assert!(!Measurements {
        startup_to_paint_report_ms: 1500.001,
        ..at_limit
    }
    .passed());
    assert!(!Measurements {
        idle_cpu_percent: 0.301,
        ..at_limit
    }
    .passed());
    assert!(!Measurements {
        hidden_rss_bytes: 60_000_001,
        ..at_limit
    }
    .passed());
    assert!(!Measurements {
        open_rss_bytes: 250_000_001,
        ..at_limit
    }
    .passed());
}
