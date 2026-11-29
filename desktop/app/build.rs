fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "report_first_paint",
            "runtime_status",
            "gateway_job_sample",
            "gateway_next_event",
        ]),
    ))
    .expect("validate desktop configuration");
}
