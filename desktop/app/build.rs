fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "report_first_paint",
            "runtime_status",
            "machine_overview",
            "machine_inventory",
            "machine_control",
            "gateway_jobs",
            "gateway_approvals",
            "gateway_events",
            "gateway_job_events",
            "gateway_next_event",
            "next_navigation",
            "notify",
            "integration_status",
            "set_link_handler",
            "set_native_notifications",
            "set_close_to_tray",
        ]),
    ))
    .expect("validate desktop configuration");
}
