// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
//! 匯出 PDF（SPEC §14.3）：用 WebView2 的 PrintToPdf 把目前頁面（列印版面，@media print）直接存成 PDF，不跳列印視窗。
//! 只有 Windows 支援；其他平台由前端改用系統列印。

#[cfg(windows)]
mod imp {
    use std::sync::mpsc;
    use std::time::Duration;

    use tauri::WebviewWindow;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_2, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{Interface, HSTRING};

    pub async fn print(window: WebviewWindow, path: String, title: String) -> Result<(), String> {
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        let fail = tx.clone();
        window
            .with_webview(move |wv| {
                let started = (|| -> windows::core::Result<()> {
                    unsafe {
                        let core = wv.controller().CoreWebView2()?;
                        let core7: ICoreWebView2_7 = core.cast()?;
                        let env: ICoreWebView2Environment6 = core.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
                        let s = env.CreatePrintSettings()?;
                        // A4 直式；頁首放專案名稱，頁尾放頁碼（WebView2 內建），不印網址
                        s.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
                        s.SetPageWidth(8.27)?;
                        s.SetPageHeight(11.69)?;
                        s.SetMarginTop(0.55)?;
                        s.SetMarginBottom(0.6)?;
                        s.SetMarginLeft(0.55)?;
                        s.SetMarginRight(0.55)?;
                        s.SetShouldPrintBackgrounds(true)?;
                        s.SetShouldPrintHeaderAndFooter(true)?;
                        s.SetHeaderTitle(&HSTRING::from(title))?;
                        s.SetFooterUri(&HSTRING::from(""))?;
                        let done = tx.clone();
                        let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                            let r = match hr {
                                Ok(()) if ok => Ok(()),
                                Ok(()) => Err("WebView2 回報列印成 PDF 失敗（檔案可能被其他程式開著）".to_string()),
                                Err(e) => Err(format!("列印成 PDF 失敗：{}", e.message())),
                            };
                            let _ = done.send(r);
                            Ok(())
                        }));
                        core7.PrintToPdf(&HSTRING::from(path), &s, &handler)?;
                    }
                    Ok(())
                })();
                if let Err(e) = started {
                    let _ = fail.send(Err(format!("無法開始列印成 PDF：{}", e.message())));
                }
            })
            .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(Duration::from_secs(180))
                .unwrap_or_else(|_| Err("列印成 PDF 逾時".to_string()))
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

/// 把呼叫的視窗目前的頁面存成 PDF。
#[tauri::command]
pub async fn print_to_pdf(window: tauri::WebviewWindow, path: String, title: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::print(window, path, title).await
    }
    #[cfg(not(windows))]
    {
        let _ = (window, path, title);
        Err("這個平台不支援直接存成 PDF".into())
    }
}
