// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
//! 真的截螢幕（SPEC §9.3「AI 試玩與截圖」，桌面版的備案）：WebView2 的 DevTools `Page.captureScreenshot`，
//! 只截 App 視窗裡的一塊（CSS 像素），回傳 PNG 的 base64。
//! 前端截之前會把試玩用的 iframe 放到右下角的小視窗、確認那個範圍最上面就是它（src/interactive/probe.ts）；
//! 這裡再限制範圍的大小。只有 Windows。

/// 範圍合不合理：有限的數字、不是負的、寬高至少 1、不超過 8000
pub fn clip_ok(x: f64, y: f64, width: f64, height: f64) -> bool {
    [x, y, width, height].iter().all(|v| v.is_finite())
        && x >= 0.0
        && y >= 0.0
        && x <= 20000.0
        && y <= 20000.0
        && (1.0..=8000.0).contains(&width)
        && (1.0..=8000.0).contains(&height)
}

#[cfg(windows)]
mod imp {
    use std::sync::mpsc;
    use std::time::Duration;

    use tauri::WebviewWindow;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::{w, HSTRING};

    pub async fn capture(window: WebviewWindow, x: f64, y: f64, width: f64, height: f64) -> Result<String, String> {
        let (tx, rx) = mpsc::channel::<Result<String, String>>();
        let fail = tx.clone();
        let params = serde_json::json!({
            "format": "png",
            "fromSurface": true,
            "captureBeyondViewport": false,
            "clip": { "x": x, "y": y, "width": width, "height": height, "scale": 1 }
        })
        .to_string();
        window
            .with_webview(move |wv| {
                let started = (|| -> windows::core::Result<()> {
                    unsafe {
                        let core = wv.controller().CoreWebView2()?;
                        let done = tx.clone();
                        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, json| {
                            let r = match hr {
                                Ok(()) => serde_json::from_str::<serde_json::Value>(&json)
                                    .ok()
                                    .and_then(|v| v.get("data").and_then(|d| d.as_str()).map(str::to_string))
                                    .ok_or_else(|| "截圖的結果讀不懂".to_string()),
                                Err(e) => Err(format!("截圖失敗：{}", e.message())),
                            };
                            let _ = done.send(r);
                            Ok(())
                        }));
                        core.CallDevToolsProtocolMethod(w!("Page.captureScreenshot"), &HSTRING::from(params.as_str()), &handler)?;
                    }
                    Ok(())
                })();
                if let Err(e) = started {
                    let _ = fail.send(Err(format!("無法開始截圖：{}", e.message())));
                }
            })
            .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(15)).unwrap_or_else(|_| Err("截圖逾時".to_string())))
            .await
            .map_err(|e| e.to_string())?
    }
}

/// 截呼叫的視窗裡的一塊（CSS 像素），回傳 PNG 的 base64
#[tauri::command]
pub async fn capture_region(window: tauri::WebviewWindow, x: f64, y: f64, width: f64, height: f64) -> Result<String, String> {
    if !clip_ok(x, y, width, height) {
        return Err("截圖的範圍不合理".into());
    }
    #[cfg(windows)]
    {
        imp::capture(window, x, y, width, height).await
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("只有 Windows 桌面版能真的截螢幕".into())
    }
}

#[cfg(test)]
mod tests {
    use super::clip_ok;

    #[test]
    fn sane_clip_only() {
        assert!(clip_ok(10.0, 20.0, 800.0, 600.0));
        assert!(clip_ok(0.0, 0.0, 1.0, 1.0));
        for (x, y, w, h) in [(-1.0, 0.0, 10.0, 10.0), (0.0, 0.0, 0.0, 10.0), (0.0, 0.0, 9000.0, 10.0), (f64::NAN, 0.0, 10.0, 10.0), (0.0, f64::INFINITY, 10.0, 10.0)] {
            assert!(!clip_ok(x, y, w, h), "{x} {y} {w} {h}");
        }
    }
}
