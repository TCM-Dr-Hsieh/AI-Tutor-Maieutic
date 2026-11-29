// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
//! 一鍵連結 OpenRouter（SPEC §16.2）的本機回呼網址：在 localhost 的隨機埠等一次 /callback 請求，取出 code 與 state。
//! 授權碼換金鑰（PKCE）由前端完成；這裡只負責接住瀏覽器轉回來的那一次請求。

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct OAuthState {
    listeners: Mutex<Option<Vec<TcpListener>>>,
    cancel: Arc<AtomicBool>,
}

#[derive(serde::Serialize)]
pub struct OAuthCallback {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

const PAGE_OK: &str = "<!doctype html><meta charset=utf-8><title>AI-Tutor-Maieutic</title><body style=\"font-family:sans-serif;text-align:center;padding:60px\"><h2>✓ 已連結 OpenRouter</h2><p>可以關閉這個分頁，回到 AI-Tutor-Maieutic。</p></body>";
const PAGE_FAIL: &str = "<!doctype html><meta charset=utf-8><title>AI-Tutor-Maieutic</title><body style=\"font-family:sans-serif;text-align:center;padding:60px\"><h2>沒有完成連結</h2><p>可以關閉這個分頁，回到 AI-Tutor-Maieutic 再試一次。</p></body>";

/// 開始聽 localhost 的隨機埠（IPv4 與 IPv6 同一個埠），回傳埠號。
#[tauri::command]
pub fn oauth_listen(state: tauri::State<OAuthState>) -> Result<u16, String> {
    let v4 = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = v4.local_addr().map_err(|e| e.to_string())?.port();
    let mut list = vec![v4];
    // 瀏覽器可能把 localhost 解析成 ::1
    if let Ok(v6) = TcpListener::bind(("::1", port)) {
        list.push(v6);
    }
    for l in &list {
        l.set_nonblocking(true).map_err(|e| e.to_string())?;
    }
    state.cancel.store(false, Ordering::SeqCst);
    *state.listeners.lock().unwrap() = Some(list);
    Ok(port)
}

/// 等瀏覽器轉回 /callback（最多 10 分鐘，可以取消）。
#[tauri::command]
pub async fn oauth_wait(state: tauri::State<'_, OAuthState>) -> Result<OAuthCallback, String> {
    let listeners = state.listeners.lock().unwrap().take().ok_or("還沒有開始等待回呼")?;
    let cancel = state.cancel.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + Duration::from_secs(600);
        while Instant::now() < deadline {
            if cancel.load(Ordering::SeqCst) {
                return Err("已取消".to_string());
            }
            for l in &listeners {
                if let Ok((stream, _)) = l.accept() {
                    if let Some(cb) = handle(stream) {
                        return Ok(cb);
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Err("等待授權逾時（10 分鐘）".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn oauth_cancel(state: tauri::State<OAuthState>) {
    state.cancel.store(true, Ordering::SeqCst);
    *state.listeners.lock().unwrap() = None;
}

/// 讀一個請求：是 /callback 就回傳結果，其他路徑（例如 favicon）回 404 繼續等。
fn handle(mut stream: TcpStream) -> Option<OAuthCallback> {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf).ok()?;
    let req = String::from_utf8_lossy(&buf[..n]);
    let target = req.lines().next()?.split_whitespace().nth(1)?.to_string();
    let (path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
    if path != "/callback" {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return None;
    }
    let mut cb = OAuthCallback { code: None, state: None, error: None };
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let v = decode(v);
        match k {
            "code" => cb.code = Some(v),
            "state" => cb.state = Some(v),
            "error" | "error_description" => cb.error = Some(v),
            _ => {}
        }
    }
    let page = if cb.code.is_some() { PAGE_OK } else { PAGE_FAIL };
    let _ = write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        page.len(),
        page
    );
    Some(cb)
}

/// 網址的 % 編碼解碼（+ 視為空白）。
fn decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                    out.push(b);
                    i += 3;
                    continue;
                }
                out.push(b'%');
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::decode;

    #[test]
    fn decodes_query_values() {
        assert_eq!(decode("abc%2Fdef"), "abc/def");
        assert_eq!(decode("a+b"), "a b");
        assert_eq!(decode("%E4%B8%AD"), "中");
        assert_eq!(decode("100%"), "100%");
    }
}
