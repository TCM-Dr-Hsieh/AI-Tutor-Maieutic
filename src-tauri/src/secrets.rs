// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
//! 金鑰存在作業系統的安全儲存區（SPEC §16.2）：Windows 認證管理員。
//! 不寫進設定檔、不同步。只接受固定的名稱，避免前端拿來存任意資料。

const SERVICE: &str = "io.github.tcmdrhsieh.aitutormaieutic";
const ALLOWED: &[&str] = &["api-key", "embedding-key", "rerank-key", "asr-key", "proof-key", "tts-key", "image-key", "selftest"];

fn check(name: &str) -> Result<(), String> {
    if ALLOWED.contains(&name) {
        Ok(())
    } else {
        Err(format!("不允許的金鑰名稱：{name}"))
    }
}

#[cfg(windows)]
fn entry(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, name).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn secret_get(name: String) -> Result<Option<String>, String> {
    check(&name)?;
    #[cfg(windows)]
    {
        match entry(&name)?.get_password() {
            Ok(p) => Ok(Some(p)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(not(windows))]
    {
        Err("這個平台還不支援安全儲存區".into())
    }
}

#[tauri::command]
pub fn secret_set(name: String, value: String) -> Result<(), String> {
    check(&name)?;
    #[cfg(windows)]
    {
        entry(&name)?.set_password(&value).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = value;
        Err("這個平台還不支援安全儲存區".into())
    }
}

#[tauri::command]
pub fn secret_delete(name: String) -> Result<(), String> {
    check(&name)?;
    #[cfg(windows)]
    {
        match entry(&name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(not(windows))]
    {
        Err("這個平台還不支援安全儲存區".into())
    }
}
