// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 隔離的 iframe（SPEC §9.3）：sandbox 只給 allow-scripts、allow-pointer-lock，srcdoc 放組好的網頁（page.ts）。
 * App 只收這個 iframe 送來的、帶標記的幾種訊息；形狀、長度不對的丟掉，內容一律當成不可信的資料。
 */
import { RUNTIME_TAG } from "./runtime";

/** sandbox 的權限：沒有 allow-same-origin、allow-top-navigation、allow-popups、allow-forms */
export const FRAME_SANDBOX = "allow-scripts allow-pointer-lock";
/** 一開始的高度（網頁回報內容的高度之前；3D 場景通常照這個大小） */
export const FRAME_INITIAL_HEIGHT = 360;
export const FRAME_MIN_HEIGHT = 120;

/** 每種訊息的長度上限（字元） */
const LIMITS = { report: 2000, error: 300, console: 300, uri: 200, save: 200 * 1024 };

/** 送來的進度太大（連傳都不傳過去）：交給 save 的是這個記號，App 說明「進度太大，沒有存」 */
export const SAVE_TOO_LARGE = "\u0000too-large";

export interface FrameEvents {
  ready?(): void;
  height?(h: number): void;
  report?(text: string): void;
  /** 存進度：網頁送來的 JSON 文字（App 再檢查大小、能不能解析） */
  save?(json: string): void;
  error?(text: string): void;
  console?(text: string): void;
  /** 被擋下的：旁邊的檔案、網路、子框架（iframe、shadow DOM、document.write 這類）、點了的連結（不會開）、其他 */
  blocked?(kind: "file" | "net" | "frame" | "link" | "other", uri: string): void;
  /** 試玩的回覆（SPEC §9.3「AI 試玩與截圖」）：result 是網頁送來的資料，probe.ts 再照指令檢查形狀與大小 */
  probe?(id: number, ok: boolean, result: unknown, error: string | null): void;
  /** 被 App 強制拿掉了（原生防護在執行中失效，killAllFrames）：iframe 已經不在，收尾、說明原因 */
  killed?(reason: string): void;
}

const frames = new Map<HTMLIFrameElement, FrameEvents>();

/**
 * 拿掉所有正在跑的互動網頁（白板上的區塊、大視窗、AI 的試玩與檢查），通知它們原因（SPEC §9.3；外部審查 P2：
 * 原生防護在執行中失效時，已經開著的網頁原本照常跑）。WebView2 回報的是子框架，對不回是哪一個，所以全部停掉
 */
export function killAllFrames(reason: string): void {
  for (const [frame, ev] of [...frames]) {
    frames.delete(frame);
    frame.remove();
    try {
      ev.killed?.(reason);
    } catch {
      /* 一個收尾失敗不影響其他的 */
    }
  }
}
let listening = false;

/** 收到的訊息 → 照種類檢查後交給那個 iframe 的處理（測試直接呼叫） */
export function dispatchFrameMessage(source: unknown, data: unknown): boolean {
  let ev: FrameEvents | undefined;
  for (const [frame, handlers] of frames) {
    if (frame.contentWindow && frame.contentWindow === source) {
      ev = handlers;
      break;
    }
  }
  if (!ev || !data || typeof data !== "object") return false;
  const d = data as Record<string, unknown>;
  if (d[RUNTIME_TAG] !== 1 || typeof d.type !== "string") return false;
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);
  switch (d.type) {
    case "ready":
      ev.ready?.();
      return true;
    case "height": {
      const h = typeof d.h === "number" && Number.isFinite(d.h) ? d.h : NaN;
      if (h > 0 && h < 100000) ev.height?.(h);
      return true;
    }
    case "report": {
      const t = str(d.text, LIMITS.report);
      if (t != null) ev.report?.(t);
      return true;
    }
    case "save": {
      // 太大的整個交給 App 判斷（說明「進度太大，沒有存」）：只截斷會變成壞掉的 JSON
      if (typeof d.json === "string") ev.save?.(d.json.length > LIMITS.save ? SAVE_TOO_LARGE : d.json);
      return true;
    }
    case "error": {
      const t = str(d.text, LIMITS.error);
      if (t != null) ev.error?.(t);
      return true;
    }
    case "console": {
      const t = str(d.text, LIMITS.console);
      if (t != null) ev.console?.(t);
      return true;
    }
    case "blocked": {
      const kind = d.kind === "file" || d.kind === "net" || d.kind === "frame" || d.kind === "link" ? d.kind : "other";
      const uri = str(d.uri, LIMITS.uri);
      if (uri != null) ev.blocked?.(kind, uri);
      return true;
    }
    case "probe": {
      if (typeof d.id === "number" && Number.isFinite(d.id)) ev.probe?.(d.id, d.ok === true, d.result, str(d.error, LIMITS.error));
      return true;
    }
    default:
      return false;
  }
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("message", (e: MessageEvent) => {
    dispatchFrameMessage(e.source, e.data);
  });
}

/** 桌面版：把組好的網頁存成暫存檔，用 asset 網址載入（SPEC §9.3） */
export interface FrameServer {
  /** 網頁的 origin（網頁引用旁邊的檔案時，被擋下的網址在這底下） */
  origin(): Promise<string>;
  /** 存成暫存檔，回傳網址；release 刪掉。signal：這一輪的停止訊號（等防護裝好時按了停止就丟出 AbortError） */
  put(html: string, signal?: AbortSignal): Promise<{ url: string; release(): void }>;
}

export interface MountedFrame {
  frame: HTMLIFrameElement;
  /** 拿掉 iframe（裡面的程式一起結束） */
  destroy(): void;
}

/**
 * 網頁怎麼載入：srcdoc（瀏覽器版；和 App 在同一個程序），或桌面版存成暫存檔、用 asset 網址載入
 * （另一個網站 → 另一個程序：寫錯的無窮迴圈不會卡住 App；2026-11-30 桌面版實測）
 */
export type FrameSource = { srcdoc: string } | { src: string };

/** 建立隔離的 iframe 放進 host；destroy 時拿掉 */
export function mountFrame(host: HTMLElement, page: FrameSource, ev: FrameEvents, opt: { title: string; height?: number }): MountedFrame {
  listen();
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", FRAME_SANDBOX);
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("title", opt.title);
  frame.className = "interactive-frame";
  frame.style.height = `${opt.height ?? FRAME_INITIAL_HEIGHT}px`;
  if ("srcdoc" in page) frame.srcdoc = page.srcdoc;
  else frame.src = page.src;
  frames.set(frame, ev);
  host.appendChild(frame);
  return {
    frame,
    destroy() {
      frames.delete(frame);
      frame.remove();
    },
  };
}

/** 網頁回報的高度 → iframe 的高度（最低 120px、最高約一個畫面高：預設 80vh） */
export function clampFrameHeight(h: number, viewport: number, frac = 0.8): number {
  const max = Math.max(FRAME_MIN_HEIGHT, Math.round(viewport * frac));
  return Math.min(max, Math.max(FRAME_MIN_HEIGHT, Math.ceil(h)));
}
