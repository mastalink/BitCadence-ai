fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "report_first_paint",
            "runtime_status",
            "gateway_jobs",
            "gateway_approvals",
            "gateway_events",
            "gateway_job_events",
            "gateway_next_event",
            "plugin_list",
            "plugin_pause",
            "plugin_approve",
            "plugin_enable",
            "plugin_run_action",
            "plugin_action_result",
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
