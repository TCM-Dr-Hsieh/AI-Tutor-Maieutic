// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 桌面版互動網頁的原生防護裝好了沒（SPEC §9.3；src-tauri/src/frames.rs 的 interactive_guard）：
 * WebView2 的導覽攔截、子框架防護有一層沒裝好（WebView2 太舊、註冊失敗），互動網頁就不執行
 * （外部審查 P2：原本照常執行，前端也不知道少了保護）。每次載入前問一次（裝好之後還可能壞掉，不記住）。
 * 子框架那一層要等第一個 iframe 建立時才知道裝不裝得上：還在裝時先放一個空白、沒有權限、看不見的小 iframe，
 * 讓它在第一份互動網頁之前就確定（子 agent 複查 P3：原本第一份網頁才發現，那一份是空白、看不到原因）。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * 「防護失效」的通知沒接上時的說明：不是 WebView2 的問題（多半是 App 內部的通訊），請重開 App
 * （子 agent 第六次複查 P3：原本也叫人更新 WebView2）
 */
export const frameWatchMessage = (why: string) => `互動網頁需要的安全通知${why}，為了安全不執行互動網頁。請重開 App 再試一次。`;

/** 沒裝好時的說明（原因＋怎麼辦） */
export const frameGuardMessage = (why: string) =>
  `這台電腦的 WebView2 少了互動網頁需要的安全防護（${why}），為了安全不執行互動網頁。請更新 Microsoft Edge WebView2 Runtime 後重開 App。`;

/** 放一個空白的小 iframe（沙盒、沒有任何權限、看不見、點不到）；回傳拿掉它的函式 */
function primeFrame(): () => void {
  if (typeof document === "undefined" || !document.body) return () => undefined;
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "");
  f.setAttribute("aria-hidden", "true");
  f.tabIndex = -1;
  f.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;";
  f.src = "about:blank";
  document.body.appendChild(f);
  return () => f.remove();
}

export interface FrameGuardOptions {
  /** 問 Rust：true 裝好了、false 還在裝（剛啟動）、丟出錯誤是沒裝好（原因） */
  ask?: () => Promise<boolean>;
  /** 還在裝時每 waitMs 再問一次，最多 tries 次（等的途中有人重接通知時，從看到的那一輪起算再給 tries 次，只給一次） */
  waitMs?: number;
  tries?: number;
  /** 這一輪的停止訊號：按了就丟出 AbortError（子 agent 複查 P3：原本等防護時不看停止，最多 5 秒） */
  signal?: AbortSignal;
  /** 還在裝時放的小 iframe（測試換掉） */
  prime?: () => () => void;
  /**
   * 要求已經接上「防護失效」的通知（GuardWatch）：沒接上就不執行；還在接就等；接失敗先重接一次，還是失敗就不執行
   * （第三次外部審查 P2：原本接失敗也照樣執行，防護之後失效時已經開著的網頁停不掉）。桌面版載入互動網頁時用 guardWatch
   */
  watch?: GuardWatch;
}

const abortError = () => new DOMException("已停止", "AbortError");

type Listen = (event: string, handler: (e: { payload: unknown }) => void) => Promise<() => void>;

const reasonOf = (e: unknown) => (typeof e === "string" ? e : (e as Error)?.message || String(e));

/**
 * p 和停止比誰先：按了停止就丟出 AbortError，不等 p（p 晚到的結果、錯誤都丟掉）。
 * 呼叫前要先看過 signal.aborted（已經停止的訊號不會再通知）
 */
function orAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(abortError());
    signal.addEventListener("abort", stop, { once: true });
    const off = () => signal.removeEventListener("abort", stop);
    p.then(
      (v) => (off(), resolve(v)),
      (e: unknown) => (off(), reject(e)),
    );
  });
}

/**
 * 「防護失效」的通知接上了沒（start 之後才有；接失敗可以重接）。
 * 接的時候 timeoutMs 內沒有回應就當成接失敗（下次可以重接）；重複接時只採用最新一次的結果，過時的成功了就取消它
 * （子 agent 第六次複查 P3：原本一直沒回應就永遠還在接；開發時熱更新接兩次，晚回來的舊結果蓋掉新的狀態）
 */
export class GuardWatch {
  private state: { kind: "none" | "pending" | "ok" } | { kind: "failed"; why: string } = { kind: "none" };
  private args: { onFail: (message: string) => void; listenTo: Listen } | null = null;
  /** 第幾次接（只採用最新一次的結果） */
  private gen = 0;

  constructor(private readonly timeoutMs = 5000) {}

  /** 聽 Rust 的通知（interactive-guard-failed，內容是原因），交出說明（frameGuardMessage） */
  start(onFail: (message: string) => void, listenTo: Listen = (event, handler) => listen(event, handler)): Promise<() => void> {
    this.args = { onFail, listenTo };
    return this.subscribe();
  }

  /** 接失敗時重接 */
  retry(): void {
    if (this.args && this.state.kind === "failed") void this.subscribe().catch(() => undefined);
  }

  get status(): { kind: "none" | "pending" | "ok" } | { kind: "failed"; why: string } {
    return this.state;
  }

  /** 第幾次接（每次接、重接都會變）：等的途中變了，表示有人重接過 */
  get generation(): number {
    return this.gen;
  }

  private subscribe(): Promise<() => void> {
    const { onFail, listenTo } = this.args!;
    const gen = ++this.gen;
    this.state = { kind: "pending" };
    const t = setTimeout(() => {
      if (gen === this.gen && this.state.kind === "pending") this.state = { kind: "failed", why: `${this.timeoutMs / 1000} 秒內沒有回應` };
    }, this.timeoutMs);
    const p = listenTo("interactive-guard-failed", (e) => onFail(frameGuardMessage(typeof e.payload === "string" && e.payload ? e.payload : "原因不明")));
    p.then(
      (unlisten) => {
        clearTimeout(t);
        // 已經有更新的一次在接（或接好了）：這一個取消，不留重複的（取消失敗也不留下未處理的錯誤：子 agent 第七次複查 P3）
        if (gen !== this.gen) {
          void Promise.resolve(unlisten()).catch(() => undefined);
          return;
        }
        this.state = { kind: "ok" };
      },
      (e: unknown) => {
        clearTimeout(t);
        if (gen === this.gen) this.state = { kind: "failed", why: reasonOf(e) };
      },
    );
    return p;
  }
}

/** App 用的那一份：main.tsx 啟動時接上，桌面版載入互動網頁前要求接好了（boardInteractive.ts 的 frameServer） */
export const guardWatch = new GuardWatch();

/**
 * 聽 Rust 的「防護在執行中失效」通知（interactive-guard-failed，內容是原因）：交出說明（frameGuardMessage）。
 * App 啟動時（桌面版）接上 killAllFrames：所有正在跑的互動網頁立刻停掉（外部審查 P2；使用者定案）
 */
export function watchFrameGuard(onFail: (message: string) => void, listenTo?: Listen): Promise<() => void> {
  return guardWatch.start(onFail, listenTo);
}

/**
 * 小 iframe 同時好幾個在等時共用一個，最後一個結束才拿掉（子 agent 第二次複查 P3：剛啟動時白板上好幾個區塊各放一個）。
 * refresh：換一個新的（小 iframe 比 Rust 登記事件早建立時收不到 FrameCreated，一直還在裝；第二次複查 P3）
 */
let shared: { remove: () => void; users: number } | null = null;
function usePrime(create: () => () => void): { refresh(): void; release(): void } {
  const s = (shared ??= { remove: create(), users: 0 });
  s.users++;
  let done = false;
  return {
    refresh() {
      if (done) return;
      s.remove();
      s.remove = create();
    },
    release() {
      if (done) return;
      done = true;
      if (--s.users === 0) {
        s.remove();
        if (shared === s) shared = null;
      }
    },
  };
}

/** 裝好了就回來；沒裝好、等太久丟出錯誤（frameGuardMessage）；按了停止丟出 AbortError */
export async function ensureFrameGuard(opt: FrameGuardOptions = {}): Promise<void> {
  const { ask = () => invoke<boolean>("interactive_guard"), waitMs = 100, tries = 50, signal, prime = primeFrame, watch } = opt;
  let primed: ReturnType<typeof usePrime> | null = null;
  let retried = false;
  let limit = tries;
  const seen = watch?.generation;
  try {
    for (let i = 0; ; i++) {
      if (signal?.aborted) throw abortError();
      // 「防護失效」的通知要先接好（沒接好的話，防護之後失效時停不掉已經開著的網頁）；根本沒接（不該發生）就不問了
      if (watch?.status.kind === "none") throw new Error(frameWatchMessage("沒有接上（沒有接上防護失效的通知）"));
      let ready: boolean;
      try {
        // 問的時候也看停止（第四次外部審查 P3：原本回覆晚到時按了停止還要等，之後還寫一次暫存檔才被擋下）
        ready = await orAbort(ask(), signal);
      } catch (e) {
        if (signal?.aborted) throw abortError();
        throw new Error(frameGuardMessage(reasonOf(e)));
      }
      // 通知的狀態都在問完 Rust 之後才看（問的那一下可能剛好接好、接失敗、有人重接）：
      // 第五次外部審查 P3（剛好接好）、第六次外部審查 P3（別的區塊剛好重接）、子 agent 第十一次複查 P3（自己的剛好接失敗：原本不重接就報錯）
      if (watch) {
        const w = watch.status;
        if (w.kind === "failed") {
          // 這次等的途中已經有人重接過（自己，或別的區塊重接後馬上又失敗）：不再重接，不執行
          // （子 agent 第九次複查 P3：原本又重接一次，嘗試次數變成 1＋同時在等的區塊數）
          if (watch.generation !== seen) throw new Error(frameWatchMessage(`接不上（收不到防護失效的通知：${w.why}）`));
          watch.retry();
        }
        // 這次等的途中重接過（自己，或同時在等的別的區塊重接的）：重接的那一次有自己的一整段等待時間，只給一次；
        // 之後再失敗就不執行（第四次外部審查 P3：原本和第一次共用，等的途中才重接時，接好前就叫人重開 App；
        // 子 agent 第八次複查 P3：原本只有自己重接的那一個多等，同時在等的別的區塊照原本的時間放棄）
        if (!retried && watch.generation !== seen) {
          retried = true;
          limit = i + tries;
        }
      }
      // 通知接好了沒（第五次外部審查 P3：原本用問之前記下的，問的那一下剛好接好時，最後一次還是叫人重開 App）
      const watching = !watch || watch.status.kind === "ok";
      if (ready === true && watching) return;
      if (i + 1 >= limit) throw new Error(ready === true ? frameWatchMessage("一直沒有接上（收不到防護失效的通知）") : frameGuardMessage("啟動後一直沒有裝好"));
      if (ready !== true) {
        if (!primed) primed = usePrime(prime);
        else if (i % 10 === 0) primed.refresh();
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        const t = setTimeout(done, waitMs);
        signal?.addEventListener("abort", done, { once: true });
      });
    }
  } finally {
    primed?.release();
  }
}
