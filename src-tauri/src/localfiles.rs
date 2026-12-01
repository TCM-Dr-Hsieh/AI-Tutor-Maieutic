// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
//! 白板的連結開電腦裡的檔案（SPEC §9.4）：只開白名單上的文件類型，資料夾用檔案總管開。
//!
//! 白板的內容可能是 AI 寫的或學習包帶的：用系統預設的程式開檔案時，`.py`、`.chm` 這類「預設動作就是執行」的檔案
//! 點一下就會執行（黑名單永遠列不完；子 agent 複查 P1）。所以這一層只認白名單，前端也沒有「開任意路徑」的權限
//! （capabilities 不給 `opener:allow-open-path`），一定要經過這裡。

/// 可以用預設的程式開的檔案（文件、圖、聲音、影片、網頁）；巨集文件（.docm、.xlsm…）不在裡面
pub const OPENABLE_EXTS: &[&str] = &[
    "pdf", "txt", "md", "csv", "tsv", "json", "log", "xml", "yaml", "yml", "rtf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods",
    "odp", "epub", "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "tif", "tiff", "heic", "avif", "ico", "mp3", "wav", "m4a", "aac", "ogg",
    "flac", "mp4", "webm", "m4v", "mov", "mkv", "avi", "wmv", "html", "htm",
];

/// 這個檔案可以開嗎（不可以時回傳原因）。路徑裡除了磁碟代號以外不能有 `:`（替代資料流），檔名結尾不能是點或空白
/// （Windows 會去掉，副檔名就變了）
pub fn check_openable(path: &str) -> Result<(), String> {
    if path.char_indices().any(|(i, c)| c == ':' && i != 1) {
        return Err("路徑不合法（含有 :）".into());
    }
    let name = path.trim_end_matches(['\\', '/']).rsplit(['\\', '/']).next().unwrap_or("");
    if name.is_empty() || name.ends_with('.') || name.ends_with(' ') {
        return Err("檔名不合法".into());
    }
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    if OPENABLE_EXTS.contains(&ext.as_str()) {
        Ok(())
    } else if ext.is_empty() {
        Err("為了安全，不開沒有副檔名的檔案".into())
    } else {
        Err(format!("為了安全，不開這種檔案（.{ext}）"))
    }
}

/// 用系統預設的程式開電腦裡的檔案；資料夾用檔案總管開。
/// untrusted：這一刷裡的檔案的複本（AI 寫的、學習包帶的、附件）：開之前標成「來自網際網路」（Zone.Identifier），
/// Office 會用受保護的檢視打開，巨集、遠端範本不會直接跑（子 agent 第 2 次複查 P3：舊格式的 .doc、.xls 也能帶巨集）。
/// 只准標資料根目錄 `open-copies/` 底下的（App 自己複製出來的），別的檔案不寫替代資料流（子 agent 第 3 次複查 P3）。
/// 在背景執行緒做（連不到的網路分享資料夾要等逾時，不能卡住 App；子 agent 第 2 次複查 P3）
#[tauri::command]
pub async fn open_local_file<R: tauri::Runtime>(app: tauri::AppHandle<R>, path: String, untrusted: Option<bool>) -> Result<(), String> {
    use tauri::Manager;
    let copies = app.path().app_data_dir().map_err(|e| e.to_string())?.join("data").join("open-copies");
    tauri::async_runtime::spawn_blocking(move || {
        let meta = std::fs::metadata(&path).map_err(|_| format!("找不到：{path}"))?;
        if !meta.is_dir() {
            check_openable(&path)?;
            if untrusted.unwrap_or(false) {
                if !inside(std::path::Path::new(&path), &copies) {
                    return Err("只有 App 開的複本可以標成來自網際網路".into());
                }
                mark_from_internet(&path)?;
            }
        }
        tauri_plugin_opener::open_path(&path, None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// path 在 dir 底下（不是 dir 本身）：兩邊都先正規化（`..`、大小寫、捷徑都照實際的位置），找不到的一律不算
pub fn inside(path: &std::path::Path, dir: &std::path::Path) -> bool {
    match (std::fs::canonicalize(path), std::fs::canonicalize(dir)) {
        (Ok(p), Ok(d)) => p != d && p.starts_with(&d),
        _ => false,
    }
}

/// Windows 的「來自網際網路」標記（替代資料流 Zone.Identifier，ZoneId=3）
fn mark_from_internet(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::fs::write(format!("{path}:Zone.Identifier"), "[ZoneTransfer]\r\nZoneId=3\r\n").map_err(|e| format!("沒辦法標成來自網際網路：{e}"))?;
    }
    #[cfg(not(windows))]
    let _ = path;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{check_openable, inside};

    #[test]
    fn only_inside_copies() {
        let root = std::env::temp_dir().join(format!("ai-tutor-inside-{}", std::process::id()));
        let copies = root.join("open-copies");
        std::fs::create_dir_all(copies.join("abc")).unwrap();
        std::fs::write(copies.join("abc").join("x.pdf"), "x").unwrap();
        std::fs::write(root.join("y.pdf"), "y").unwrap();
        assert!(inside(&copies.join("abc").join("x.pdf"), &copies));
        // 大小寫不同、/ 與 \ 混用也是同一個位置（Windows）
        #[cfg(windows)]
        assert!(inside(std::path::Path::new(&copies.join("ABC").join("X.PDF").to_string_lossy().replace('\\', "/")), &copies));
        assert!(!inside(&root.join("y.pdf"), &copies));
        assert!(!inside(&copies.join("abc").join("..").join("..").join("y.pdf"), &copies));
        assert!(!inside(&copies, &copies));
        assert!(!inside(&copies.join("沒有.pdf"), &copies));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn whitelist_only() {
        assert!(check_openable(r"C:\資料\講義.PDF").is_ok());
        assert!(check_openable(r"\\nas\課程\成績.xlsx").is_ok());
        assert!(check_openable("D:/a/b.html").is_ok());
        for bad in [r"C:\a\solve.py", r"C:\a\x.chm", r"C:\a\setup.exe", r"C:\a\x.xlsm", r"C:\a\README", r"C:\a\x.py.", r"C:\a\x.py ", r"C:\a\x.exe:s.txt", r"\\?\C:\a\x.pdf", r"C:\a\x.lnk", r"C:\a\x.url"] {
            assert!(check_openable(bad).is_err(), "{bad}");
        }
    }
}
