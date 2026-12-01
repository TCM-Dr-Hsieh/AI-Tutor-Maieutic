// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
//! AI-Tutor-Maieutic 的 Tauri 外殼。
//!
//! 前端（React）負責大部分功能；這裡註冊外掛與少數原生功能：
//! - fs：學習資料存在 app data 目錄（SPEC §15.1）；匯出時寫入使用者選的資料夾
//! - dialog：選擇匯入、匯出的檔案與資料夾
//! - opener：用系統瀏覽器開啟線上教學影片與 OpenRouter 授權頁
//! - single-instance：同一台裝置只開一個視窗（SPEC §4.1），再次開啟時把既有視窗叫到前面
//! - pdf：WebView2 直接列印成 PDF（SPEC §14.3）
//! - secrets：金鑰存在 Windows 認證管理員（SPEC §16.2）
//! - oauth：一鍵連結 OpenRouter 的本機回呼網址（SPEC §16.2）
//! - selftest：無人值守的自我測試
//! - frames：互動網頁的 iframe 不能自己導到別的地方（SPEC §9.3）
//! - localfiles：白板的連結開電腦裡的檔案，只開白名單上的文件類型（SPEC §9.4）

mod capture;
mod frames;
mod localfiles;
mod oauth;
mod pdf;
mod secrets;
mod selftest;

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
        .manage(oauth::OAuthState::default())
        .setup(|app| {
            use tauri::Manager;
            // 影片、音檔用 asset 協定串流：設定檔裡的範圍在啟動時就解析，第一次啟動時資料夾還不存在會比對不到（403），
            // 所以先建立資料夾，再於執行期加入範圍
            let data = app.path().app_data_dir()?.join("data");
            std::fs::create_dir_all(&data)?;
            app.asset_protocol_scope().allow_directory(&data, true)?;
            selftest::setup(app.handle());
            frames::install(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pdf::print_to_pdf,
            secrets::secret_get,
            secrets::secret_set,
            secrets::secret_delete,
            oauth::oauth_listen,
            oauth::oauth_wait,
            oauth::oauth_cancel,
            selftest::selftest_dir,
            selftest::selftest_finish,
            localfiles::open_local_file,
            capture::capture_region,
            frames::interactive_guard,
        ])
        .run(tauri::generate_context!())
        .expect("啟動 AI-Tutor-Maieutic 失敗");
}
