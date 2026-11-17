//! AI-Tutor-Maieutic 的 Tauri 外殼。
//!
//! 前端（React）負責所有功能；這裡只註冊外掛：
//! - fs：學習資料存在 app data 目錄（SPEC §15.1）
//! - dialog：選擇匯入、匯出的檔案與資料夾
//! - opener：用系統瀏覽器開啟線上教學影片
//! - single-instance：同一台裝置只開一個視窗（SPEC §4.1），再次開啟時把既有視窗叫到前面

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }

    builder
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .run(tauri::generate_context!())
        .expect("啟動 AI-Tutor-Maieutic 失敗");
}
