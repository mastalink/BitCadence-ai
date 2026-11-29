//! A yes/no question the operating system draws. The webview cannot style, answer or dismiss it.

use bcd_runtime_client::RuntimeError;
use tauri::WebviewWindow;

#[cfg(windows)]
pub async fn confirm(window: WebviewWindow, message: String) -> Result<bool, RuntimeError> {
    let (send, receive) = tokio::sync::oneshot::channel();
    let parent = window.clone();
    window
        .run_on_main_thread(move || {
            let answer = parent
                .hwnd()
                .map_err(|_| RuntimeError::Rejected)
                .and_then(|handle| {
                    use windows_sys::Win32::UI::WindowsAndMessaging::{
                        MessageBoxW, IDNO, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
                    };

                    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
                    let message = wide(&message);
                    let title = wide("BitCadence Desktop");

                    // SAFETY: Tauri supplied the parent HWND and this closure runs on its UI thread. Both
                    // strings are NUL-terminated and live through the call.
                    #[allow(unsafe_code)]
                    let outcome = unsafe {
                        MessageBoxW(
                            handle.0.cast(),
                            message.as_ptr(),
                            title.as_ptr(),
                            MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
                        )
                    };
                    match outcome {
                        IDYES => Ok(true),
                        IDNO => Ok(false),
                        _ => Err(RuntimeError::Rejected),
                    }
                });
            let _ = send.send(answer);
        })
        .map_err(|_| RuntimeError::Rejected)?;
    receive.await.map_err(|_| RuntimeError::Rejected)?
}

#[cfg(not(windows))]
pub async fn confirm(_: WebviewWindow, _: String) -> Result<bool, RuntimeError> {
    Err(RuntimeError::Rejected)
}
