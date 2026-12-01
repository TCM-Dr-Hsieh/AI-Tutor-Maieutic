// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
//! 互動網頁的 iframe 不能自己導到別的地方（SPEC §9.3）。
//!
//! sandbox 擋不住 iframe 把自己導到別的網址（`location = "https://…?資料"`），CSP 也管不到導覽：網頁可以把資料塞在
//! 網址裡送出去，或載入資料夾裡別的檔案。WebView2 的 FrameNavigationStarting 在每一個 iframe 要導覽時問一次，
//! 只放行 App 自己用的：`about:srcdoc`、`about:blank`（Python 的沙盒、瀏覽器版的互動網頁），
//! 以及資料根目錄 `interactive-run\<啟動編號>\<編號>.html` 的暫存檔（桌面版的互動網頁用 asset 協定載入，放在另一個程序）。
//! 其他一律取消。
//!
//! 暫存檔的網址照實解析（子 agent 複查 P2：原本只看網址裡有沒有那一段字，在查詢字串、# 後面加上就能過，
//! 而 asset 協定只看路徑，資料夾裡任何檔案都載得到）：不准有 ? 和 #，路徑解碼後要在 interactive-run 底下、
//! 檔名只有英數字。
//!
//! 防護有一層沒裝好（WebView2 太舊、註冊失敗；外部審查 P2：原本略過、照常執行）就記下原因：前端每次載入互動網頁前
//! 問 interactive_guard，沒裝好就不執行（src/platform/frameGuard.ts）；導覽攔截這一層也不再放行互動網頁的暫存檔
//! （子框架那一層是第一份網頁建立時才知道：同一份的 FrameCreated 在它開始導覽之前，記下之後它的導覽就被取消）。
//! 全部註冊好之後還算「還在裝」：第一個 iframe 建立、確定子框架防護裝得上時才算好（前端還在裝時先放一個空白、
//! 沒有權限的小 iframe，第一份互動網頁之前就確定；子 agent 複查 P3）。拿不到 iframe、讀不到網址這類錯誤也一律不放行。

use std::sync::{Mutex, OnceLock};

/// 互動網頁的原生防護（導覽攔截、子框架）的狀態
#[derive(Clone, Debug, PartialEq)]
pub enum Guard {
    /// 還在裝（剛啟動；或註冊好了、還沒有 iframe 確定子框架防護裝得上）
    Pending,
    Ready,
    /// 有一層沒裝好：原因
    Failed(String),
}

pub struct GuardCell(Mutex<Guard>);

impl GuardCell {
    pub const fn new() -> Self {
        GuardCell(Mutex::new(Guard::Pending))
    }
    pub fn get(&self) -> Guard {
        self.0.lock().map(|g| g.clone()).unwrap_or_else(|_| Guard::Failed("防護的狀態讀不到".into()))
    }
    /// 有一層沒裝好：記下第一個原因（之後不會變回好的）。這一次才變成沒裝好時回傳 true
    pub fn fail(&self, why: impl Into<String>) -> bool {
        if let Ok(mut g) = self.0.lock() {
            if !matches!(*g, Guard::Failed(_)) {
                *g = Guard::Failed(why.into());
                return true;
            }
        }
        false
    }
    /// 全部裝好了（已經記下沒裝好的就不改）
    pub fn ready(&self) {
        if let Ok(mut g) = self.0.lock() {
            if *g == Guard::Pending {
                *g = Guard::Ready;
            }
        }
    }
}

static GUARD: GuardCell = GuardCell::new();

/// 變成沒裝好時通知前端（interactive-guard-failed）：所有正在跑的互動網頁立刻停掉、寫明原因
/// （外部審查 P2：原本只擋之後的載入，已經開著的照常跑；src/platform/frameGuard.ts 的 watchFrameGuard）
#[cfg(windows)]
static NOTIFY: OnceLock<Box<dyn Fn(String) + Send + Sync>> = OnceLock::new();

/// 記下沒裝好；這一次才變成沒裝好時交給 notify（之後再失敗不重複通知）
#[cfg_attr(not(windows), allow(dead_code))]
fn fail_with(cell: &GuardCell, why: String, mut notify: impl FnMut(String)) {
    if cell.fail(why.clone()) {
        notify(why);
    }
}

#[cfg(windows)]
fn fail_guard(why: impl Into<String>) {
    fail_with(&GUARD, why.into(), |w| {
        if let Some(n) = NOTIFY.get() {
            n(w);
        }
    });
}

/// 前端載入互動網頁前問：Ok(true) 裝好了、Ok(false) 還在裝、Err(原因) 沒裝好
#[tauri::command]
pub fn interactive_guard() -> Result<bool, String> {
    match GUARD.get() {
        Guard::Ready => Ok(true),
        Guard::Pending => Ok(false),
        Guard::Failed(why) => Err(why),
    }
}

/// 百分比編碼解開（不合法的編碼、解出來不是 UTF-8 時 None）
fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// 英數字（小寫）組成的一段
fn plain(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

/// iframe 可以導到這個網址嗎。run_dir：資料根目錄的 interactive-run 資料夾（完整路徑）
pub fn frame_uri_allowed(uri: &str, run_dir: &str) -> bool {
    let u = uri.trim();
    let lower = u.to_ascii_lowercase();
    if lower == "about:blank" || lower == "about:srcdoc" {
        return true;
    }
    let rest = if let Some(r) = lower.strip_prefix("http://asset.localhost/") {
        r
    } else if let Some(r) = lower.strip_prefix("https://asset.localhost/") {
        r
    } else {
        return false;
    };
    if rest.contains('?') || rest.contains('#') {
        return false;
    }
    // 先解碼再轉小寫（兩邊都用 Unicode 的 to_lowercase）：使用者資料夾名稱有 É、Ö 這類非 ASCII 的大寫字母時才對得上
    // （子 agent 第 2 次複查 P3：原本網址只轉 ASCII 小寫，解碼後的 É 還是大寫，全部被擋掉）
    let Some(path) = percent_decode(&u[u.len() - rest.len()..]) else {
        return false;
    };
    let path = path.to_lowercase().replace('/', "\\");
    let base = run_dir.replace('/', "\\").to_lowercase();
    let base = base.trim_end_matches('\\');
    let Some(tail) = path.strip_prefix(base).and_then(|t| t.strip_prefix('\\')) else {
        return false;
    };
    // <啟動編號>\<編號>.html
    let mut parts = tail.split('\\');
    let (Some(launch), Some(file), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    plain(launch) && file.strip_suffix(".html").is_some_and(plain)
}

/// 導覽攔截用：照 frame_uri_allowed，而且防護沒有全部裝好時只剩 about:（互動網頁的暫存檔也不放行）
pub fn frame_nav_allowed(uri: &str, run_dir: &str, guarded: bool) -> bool {
    if !frame_uri_allowed(uri, run_dir) {
        return false;
    }
    let lower = uri.trim().to_ascii_lowercase();
    guarded || lower == "about:blank" || lower == "about:srcdoc"
}

#[cfg(windows)]
pub fn install<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_4;
    use webview2_com::{take_pwstr, FrameCreatedEventHandler, NavigationStartingEventHandler};
    use windows::core::{Interface, PWSTR};

    {
        let app = app.clone();
        let _ = NOTIFY.set(Box::new(move |why: String| {
            use tauri::Emitter;
            let _ = app.emit("interactive-guard-failed", why);
        }));
    }
    let Some(window) = app.get_webview_window("main") else {
        fail_guard("找不到主視窗");
        return;
    };
    let run_dir = match app.path().app_data_dir() {
        Ok(d) => d.join("data").join("interactive-run").to_string_lossy().to_string(),
        // 找不到資料夾：只放行 about:（互動網頁載不到，但不會開放別的地方）
        Err(_) => String::from("\u{0}"),
    };
    let installed = window.with_webview(move |wv| unsafe {
        let r = (|| -> Result<(), String> {
            let core = wv.controller().CoreWebView2().map_err(|e| format!("拿不到 WebView2：{}", e.message()))?;
            let handler = NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    // 讀不到網址也取消（子 agent 複查 P3：原本直接回錯誤，導覽照樣放行）
                    let mut uri = PWSTR::null();
                    let allowed = args.Uri(&mut uri).is_ok() && frame_nav_allowed(&take_pwstr(uri), &run_dir, GUARD.get() == Guard::Ready);
                    if !allowed {
                        args.SetCancel(true)?;
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            core.add_FrameNavigationStarting(&handler, &mut token).map_err(|e| format!("導覽攔截裝不上：{}", e.message()))?;
            // 第二層以下的 iframe（互動網頁裡的子框架）：一律不准導覽（子 agent 第 2 次複查 P2）。
            // 子框架有自己的環境、裡面拿得到 WebRTC；網頁可以用宣告式 shadow DOM 這類寫法把子框架藏到 wb 看不到的地方，
            // 所以在 WebView2 這一層擋：不讓它載入任何內容（srcdoc 也一樣），就沒有環境可用。不靠網頁裡的 DOM
            let core4 = core.cast::<ICoreWebView2_4>().map_err(|_| "WebView2 太舊，沒有子框架的事件".to_string())?;
            // 第一個 iframe 的子框架防護裝上了才算好（之後哪一個裝不上就記成沒裝好）
            let created = FrameCreatedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    match args.Frame() {
                        Ok(frame) => match guard_children(&frame) {
                            Ok(()) => GUARD.ready(),
                            Err(why) => fail_guard(why),
                        },
                        Err(e) => fail_guard(format!("拿不到新的 iframe：{}", e.message())),
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            core4.add_FrameCreated(&created, &mut token).map_err(|e| format!("子框架防護裝不上：{}", e.message()))?;
            Ok(())
        })();
        // 註冊好了：還算「還在裝」，等第一個 iframe
        if let Err(why) = r {
            fail_guard(why);
        }
    });
    if let Err(e) = installed {
        fail_guard(format!("防護裝不上：{e}"));
    }
}

/// 這個 iframe 裡面再建的子框架（以及更深的）：導覽一律取消。裝不上時回傳原因（記下來，之後的互動網頁不執行）
#[cfg(windows)]
unsafe fn guard_children(frame: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Frame) -> Result<(), String> {
    use webview2_com::FrameChildFrameCreatedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Frame2, ICoreWebView2Frame7};
    use windows::core::Interface;
    // 擋子框架的導覽要用 Frame2：這一層建立時就先確定有（子 agent 複查 P3：原本子框架建立時才知道，那一個已經沒擋到）
    frame.cast::<ICoreWebView2Frame2>().map_err(|_| "WebView2 太舊，沒有子框架的導覽事件".to_string())?;
    let f7 = frame.cast::<ICoreWebView2Frame7>().map_err(|_| "WebView2 太舊，沒有子框架裡再建子框架的事件".to_string())?;
    let created = FrameChildFrameCreatedEventHandler::create(Box::new(|_, args| {
        if let Some(args) = args {
            match args.Frame() {
                Ok(child) => {
                    if let Err(why) = block_navigation(&child).and_then(|_| guard_children(&child)) {
                        fail_guard(why);
                    }
                }
                Err(e) => fail_guard(format!("拿不到子框架：{}", e.message())),
            }
        }
        Ok(())
    }));
    let mut token = 0i64;
    f7.add_FrameCreated(&created, &mut token).map_err(|e| format!("子框架防護裝不上：{}", e.message()))
}

#[cfg(windows)]
unsafe fn block_navigation(frame: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Frame) -> Result<(), String> {
    use webview2_com::FrameNavigationStartingEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Frame2;
    use windows::core::Interface;
    let f2 = frame.cast::<ICoreWebView2Frame2>().map_err(|_| "WebView2 太舊，沒有子框架的導覽事件".to_string())?;
    let starting = FrameNavigationStartingEventHandler::create(Box::new(|_, args| {
        if let Some(args) = args {
            args.SetCancel(true)?;
        }
        Ok(())
    }));
    let mut token = 0i64;
    f2.add_NavigationStarting(&starting, &mut token).map_err(|e| format!("子框架的導覽攔截裝不上：{}", e.message()))
}

/// 只有 Windows 版有這些防護：其他平台的互動網頁不執行
#[cfg(not(windows))]
pub fn install<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {
    let _ = GUARD.fail("只有 Windows 版有互動網頁需要的原生防護");
}

#[cfg(test)]
mod tests {
    use super::{fail_with, frame_nav_allowed, frame_uri_allowed, Guard, GuardCell};

    const RUN: &str = r"C:\Users\Me\AppData\Roaming\app\data\interactive-run";
    const RUN_URL: &str = "http://asset.localhost/C%3A%5CUsers%5CMe%5CAppData%5CRoaming%5Capp%5Cdata%5Cinteractive-run%5C";

    #[test]
    fn only_app_frames() {
        assert!(frame_uri_allowed("about:srcdoc", RUN));
        assert!(frame_uri_allowed("about:blank", RUN));
        assert!(frame_uri_allowed(&format!("{RUN_URL}mx1abc%5Cmx2def99.html"), RUN));
        assert!(!frame_uri_allowed("https://example.com/?data=secret", RUN));
        assert!(!frame_uri_allowed("http://tauri.localhost/index.html", RUN));
        assert!(!frame_uri_allowed("data:text/html,<script>1</script>", RUN));
        assert!(!frame_uri_allowed("javascript:alert(1)", RUN));
        assert!(!frame_uri_allowed("about:blank?x", RUN));
    }

    #[test]
    fn exact_run_files_only() {
        let note = "http://asset.localhost/C%3A%5CUsers%5CMe%5CAppData%5CRoaming%5Capp%5Cdata%5Cprojects%5Cp%5Cnote.md";
        // 查詢字串、# 後面帶上 interactive-run 也不行（子 agent 複查 P2）
        assert!(!frame_uri_allowed(&format!("{note}?%5Cdata%5Cinteractive-run%5C"), RUN));
        assert!(!frame_uri_allowed(&format!("{note}#/data/interactive-run/"), RUN));
        assert!(!frame_uri_allowed(note, RUN));
        // 暫存檔本身帶 ? 或 # 也不行
        assert!(!frame_uri_allowed(&format!("{RUN_URL}mx1abc%5Cmx2def99.html?x"), RUN));
        assert!(!frame_uri_allowed(&format!("{RUN_URL}mx1abc%5Cmx2def99.html#x"), RUN));
        // 只能是 <啟動編號>\<編號>.html
        assert!(!frame_uri_allowed(&format!("{RUN_URL}mx2def99.html"), RUN));
        assert!(!frame_uri_allowed(&format!("{RUN_URL}mx1abc%5Csub%5Cx.html"), RUN));
        assert!(!frame_uri_allowed(&format!("{RUN_URL}mx1abc%5C..%5C..%5Cx.html"), RUN));
        assert!(!frame_uri_allowed(&format!("{RUN_URL}mx1abc%5Cx.svg"), RUN));
        assert!(!frame_uri_allowed(&format!("{RUN_URL}mx1abc%5CX-1.html"), RUN));
        // 別的資料夾名稱剛好也叫 interactive-run
        assert!(!frame_uri_allowed("http://asset.localhost/D%3A%5Cevil%5Cdata%5Cinteractive-run%5Cmx1abc%5Cmx2.html", RUN));
        // 不合法的編碼
        assert!(!frame_uri_allowed(&format!("{RUN_URL}mx1abc%5Cmx2%ZZ.html"), RUN));
    }

    #[test]
    fn guard_state_fails_closed() {
        // 還在裝 → 裝好；有一層沒裝好就記下第一個原因，之後不會變回好的
        let g = GuardCell::new();
        assert_eq!(g.get(), Guard::Pending);
        g.ready();
        assert_eq!(g.get(), Guard::Ready);
        g.fail("WebView2 太舊");
        g.fail("第二個原因");
        g.ready();
        assert_eq!(g.get(), Guard::Failed("WebView2 太舊".into()));
        let g2 = GuardCell::new();
        g2.fail("導覽攔截裝不上");
        g2.ready();
        assert_eq!(g2.get(), Guard::Failed("導覽攔截裝不上".into()));
    }

    #[test]
    fn notify_once_when_it_fails() {
        // 變成沒裝好的那一次才通知前端（停掉所有正在跑的互動網頁；外部審查 P2），之後再失敗不重複通知
        let g = GuardCell::new();
        g.ready();
        let mut said: Vec<String> = Vec::new();
        fail_with(&g, "拿不到子框架".into(), |w| said.push(w));
        fail_with(&g, "第二個原因".into(), |w| said.push(w));
        assert_eq!(said, vec!["拿不到子框架".to_string()]);
        assert_eq!(g.get(), Guard::Failed("拿不到子框架".into()));
        // 還在裝的時候失敗也通知（那時沒有網頁在跑，通知了也沒有東西要停）
        let g2 = GuardCell::new();
        let mut said2: Vec<String> = Vec::new();
        fail_with(&g2, "導覽攔截裝不上".into(), |w| said2.push(w));
        assert_eq!(said2.len(), 1);
    }

    #[test]
    fn unguarded_blocks_run_files() {
        // 防護沒有全部裝好：互動網頁的暫存檔也不放行，只剩 about:（外部審查 P2）
        let run = format!("{RUN_URL}mx1abc%5Cmx2def99.html");
        assert!(frame_nav_allowed(&run, RUN, true));
        assert!(!frame_nav_allowed(&run, RUN, false));
        for ok in ["about:blank", "about:srcdoc", " ABOUT:BLANK "] {
            assert!(frame_nav_allowed(ok, RUN, false), "{ok}");
        }
        assert!(!frame_nav_allowed("https://example.com/", RUN, true));
        assert!(!frame_nav_allowed("https://example.com/", RUN, false));
    }

    #[test]
    fn non_ascii_user_folder() {
        // 使用者資料夾有非 ASCII 的大寫字母（É）：照樣對得上（子 agent 第 2 次複查 P3）
        let run = r"C:\Users\Élise\AppData\Roaming\app\data\interactive-run";
        let url = "http://asset.localhost/C%3A%5CUsers%5C%C3%89lise%5CAppData%5CRoaming%5Capp%5Cdata%5Cinteractive-run%5Cmx1abc%5Cmx2def.html";
        assert!(frame_uri_allowed(url, run));
        assert!(!frame_uri_allowed(&url.replace("%C3%89lise", "Other"), run));
    }
}
