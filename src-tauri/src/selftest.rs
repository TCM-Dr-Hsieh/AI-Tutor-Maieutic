// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
//! 桌面版自我測試：設了環境變數 AI_TUTOR_SELFTEST=<資料夾> 時，前端啟動後自己跑一遍原生功能
//! （安全儲存區、列印成 PDF、寫入使用者選的資料夾），把結果寫到 <資料夾>/selftest.json 後結束。
//! 用來在沒有人看著視窗的情況下驗證安裝版。

use std::path::PathBuf;

use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

pub struct SelftestDir(pub Option<PathBuf>);

pub fn setup(app: &AppHandle) {
    let dir = std::env::var_os("AI_TUTOR_SELFTEST").map(PathBuf::from);
    if let Some(d) = &dir {
        let _ = std::fs::create_dir_all(d);
        // 測試時寫入這個資料夾（正式使用時，資料夾由使用者在對話框選取後才允許寫入）
        let _ = app.fs_scope().allow_directory(d, true);
    }
    app.manage(SelftestDir(dir));
}

#[tauri::command]
pub fn selftest_dir(state: tauri::State<SelftestDir>) -> Option<String> {
    state.0.as_ref().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn selftest_finish(app: AppHandle, state: tauri::State<SelftestDir>, report: String, ok: bool) -> Result<(), String> {
    let dir = state.0.as_ref().ok_or("不是自我測試模式")?;
    std::fs::write(dir.join("selftest.json"), report).map_err(|e| e.to_string())?;
    app.exit(if ok { 0 } else { 1 });
    Ok(())
}
