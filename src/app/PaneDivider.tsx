// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 可拖曳的分界線（SPEC §7.3）：「左欄｜主畫面」與「主畫面｜對話框」。
 * 寬度存成 CSS 變數（--side-w、--chat-w）並記在這台裝置；按兩下還原預設（依螢幕寬度的預設值）。
 * 窄螢幕的抽屜模式不顯示分界線。
 * 對話框裡「對話內容｜快捷按鈕與輸入框」的橫向分界線（ComposerDivider）：上下拖曳調整輸入框的高度。
 * 記住的是想要的高度；實際高度每個對話框依自己目前的大小限制（寫在對話框上的 --composer-h），視窗變小時不會擠掉對話內容。
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

const KEY = "wb.layout.v1";

export interface Layout {
  side?: number;
  chat?: number;
  /** 左欄收起 */
  collapsed?: boolean;
  /** 對話框輸入框想要的高度（px）；沒有就是預設的兩行。實際高度依對話框目前的大小限制（ComposerDivider） */
  composer?: number;
}

export const LIMITS = { side: { min: 180, max: 480 }, chat: { min: 280, max: 720 } } as const;
/** 主畫面（白板）至少要留這麼寬 */
const MIN_MAIN = 360;

export function loadLayout(): Layout {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Layout;
  } catch {
    return {};
  }
}

export function saveLayout(l: Layout): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* 私密模式等情況存不了：這次使用有效 */
  }
}

const VAR = { side: "--side-w", chat: "--chat-w" } as const;

/** 把記住的寬度套到畫面上（App 啟動時呼叫一次） */
export function applyLayout(l: Layout = loadLayout()): void {
  const root = document.documentElement.style;
  for (const k of ["side", "chat"] as const) {
    const v = l[k];
    if (typeof v === "number" && Number.isFinite(v)) root.setProperty(VAR[k], `${Math.round(v)}px`);
    else root.removeProperty(VAR[k]);
  }
}

const COMPOSER_VAR = "--composer-h";
/** 輸入框的高度：最矮 44px；對話內容至少留 120px；輸入框區最多佔整個對話框的 60% */
export const COMPOSER = { min: 44, keepList: 120, maxShare: 0.6 } as const;

/**
 * 輸入框的高度。chat：整個對話框的高度；others：對話框裡「對話內容」與「輸入框」以外的高度（標題、快捷按鈕、附件清單、輸入框周圍）
 */
export function clampComposer(px: number, chat: number, others: number): number {
  const max = Math.min(chat * COMPOSER.maxShare, chat - others - COMPOSER.keepList);
  return Math.round(Math.max(COMPOSER.min, Math.min(max, px)));
}

/**
 * 對話框裡、對話內容與輸入框以外的高度：其他部分（標題、分界線、快捷按鈕、附件清單、提醒）的高度與上下邊距逐一加總，
 * 再加上輸入列（.composer）上下的內距。
 * - 不用「對話框 − 對話內容 − 輸入框」：輸入框太高時對話內容被擠成 0，那樣算出來會偏小（第二輪審查）。
 * - 輸入列是橫的一排（📎✏️🎤 那一欄｜輸入框｜送出），高度是三者最高的加上內距；所以只算內距，不算「輸入列 − 輸入框」
 *   （輸入框比按鈕那一欄矮時，那樣會多算）。
 */
export function composerOthers(chat: Element): number {
  const px = (v: string) => parseFloat(v) || 0;
  let sum = 0;
  for (const el of Array.from(chat.children)) {
    if (el.classList.contains("chat-list")) continue;
    const s = getComputedStyle(el);
    if (el.classList.contains("composer")) {
      sum += px(s.paddingTop) + px(s.paddingBottom) + px(s.borderTopWidth) + px(s.borderBottomWidth);
      continue;
    }
    sum += el.getBoundingClientRect().height + px(s.marginTop) + px(s.marginBottom);
  }
  return sum;
}

/** 把記住的高度依這個對話框目前的大小限制後，寫在對話框上；沒有記住的高度就拿掉（兩行） */
export function fitComposer(chat: HTMLElement): void {
  const pref = loadLayout().composer;
  if (typeof pref !== "number" || !Number.isFinite(pref)) {
    chat.style.removeProperty(COMPOSER_VAR);
    return;
  }
  const h = clampComposer(pref, chat.getBoundingClientRect().height, composerOthers(chat));
  if (chat.style.getPropertyValue(COMPOSER_VAR) !== `${h}px`) chat.style.setProperty(COMPOSER_VAR, `${h}px`);
}

export function clampWidth(which: "side" | "chat", px: number, room: number): number {
  const { min, max } = LIMITS[which];
  return Math.round(Math.max(min, Math.min(max, room - MIN_MAIN, px)));
}

/** 對話框裡的橫向分界線：往上拖輸入框變高、往下拖變矮；按兩下還原。記在這台裝置（家教與總導師的對話框共用） */
export function ComposerDivider() {
  const ref = useRef<HTMLDivElement>(null);
  /** moved：指標實際移動過（2px 以上）才算拖曳 */
  const drag = useRef<{ id: number; y0: number; h0: number; chat: number; others: number; moved: boolean } | null>(null);
  const chatOf = useCallback(() => ref.current?.closest<HTMLElement>(".chat") ?? null, []);
  const endDrag = useCallback(() => {
    if (drag.current) document.body.classList.remove("resizing-v");
    drag.current = null;
  }, []);

  // 打開時、對話框大小改變（視窗縮放）、附件清單或提醒出現時：依目前的大小重新限制記住的高度。拖曳中不動
  useLayoutEffect(() => {
    const chat = chatOf();
    if (!chat) return;
    const fit = () => {
      if (!drag.current) fitComposer(chat);
    };
    fit();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    ro?.observe(chat);
    const list = chat.querySelector(".chat-list");
    if (list) ro?.observe(list);
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(fit) : null;
    mo?.observe(chat, { childList: true });
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      // 拖曳中被卸載（換到別的畫面）：一樣要清掉拖曳的狀態
      endDrag();
    };
  }, [chatOf, endDrag]);

  const heightAt = (clientY: number): number | null => {
    const d = drag.current;
    return d ? clampComposer(d.h0 + (d.y0 - clientY), d.chat, d.others) : null;
  };

  return (
    <div
      ref={ref}
      className="chat-divider"
      role="separator"
      aria-orientation="horizontal"
      aria-label="調整輸入框高度（按兩下還原）"
      title="上下拖曳調整輸入框高度；按兩下還原"
      onPointerDown={(e) => {
        if (e.button > 0) return;
        const chat = chatOf();
        const box = chat?.querySelector(".composer textarea");
        if (!chat || !box) return;
        e.preventDefault();
        try {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          /* 沒有對應的指標（例如自動化測試）：拖曳仍由這條分界線接收 */
        }
        drag.current = { id: e.pointerId, y0: e.clientY, h0: box.getBoundingClientRect().height, chat: chat.getBoundingClientRect().height, others: composerOthers(chat), moved: false };
        document.body.classList.add("resizing-v");
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        // 原地按著（手抖一兩個像素）不算拖曳：不改高度，也不會存
        if (!d.moved && Math.abs(e.clientY - d.y0) < 2) return;
        d.moved = true;
        const h = heightAt(e.clientY);
        if (h !== null) chatOf()?.style.setProperty(COMPOSER_VAR, `${h}px`);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        const h = heightAt(e.clientY);
        endDrag();
        // 只有拖曳實際改了畫面上的高度才記住（第三、四輪審查）：原地按一下（指標沒有移動）、或拖到限制後高度沒變，
        // 都保留原本記住的值；從沒調整過時也不會因為按一下就存下限制過的高度
        if (d?.moved && h !== null && h !== Math.round(d.h0)) saveLayout({ ...loadLayout(), composer: h });
      }}
      onPointerCancel={endDrag}
      onDoubleClick={() => {
        const l = { ...loadLayout() };
        delete l.composer;
        saveLayout(l);
        chatOf()?.style.removeProperty(COMPOSER_VAR);
      }}
    />
  );
}

export default function PaneDivider(props: { which: "side" | "chat" }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number } | null>(null);

  // 拖曳中被卸載：一樣清掉拖曳的狀態（body 的 resizing）
  useEffect(
    () => () => {
      if (drag.current) document.body.classList.remove("resizing");
      drag.current = null;
    },
    [],
  );

  const widthAt = (clientX: number): number | null => {
    const host = ref.current?.parentElement;
    if (!host) return null;
    const r = host.getBoundingClientRect();
    return props.which === "side" ? clampWidth("side", clientX - r.left, r.width) : clampWidth("chat", r.right - clientX, r.width);
  };

  return (
    <div
      ref={ref}
      className={`pane-divider pd-${props.which}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.which === "side" ? "調整左欄寬度（按兩下還原）" : "調整對話框寬度（按兩下還原）"}
      title="拖曳調整寬度；按兩下還原"
      onPointerDown={(e) => {
        if (e.button > 0) return;
        e.preventDefault();
        try {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          /* 沒有對應的指標（例如自動化測試）：拖曳仍由這條分界線接收 */
        }
        drag.current = { id: e.pointerId };
        document.body.classList.add("resizing");
      }}
      onPointerMove={(e) => {
        if (!drag.current || drag.current.id !== e.pointerId) return;
        const w = widthAt(e.clientX);
        if (w !== null) document.documentElement.style.setProperty(VAR[props.which], `${w}px`);
      }}
      onPointerUp={(e) => {
        if (!drag.current) return;
        drag.current = null;
        document.body.classList.remove("resizing");
        const w = widthAt(e.clientX);
        if (w !== null) saveLayout({ ...loadLayout(), [props.which]: w });
      }}
      onPointerCancel={() => {
        drag.current = null;
        document.body.classList.remove("resizing");
      }}
      onDoubleClick={() => {
        const l = { ...loadLayout() };
        delete l[props.which];
        saveLayout(l);
        applyLayout(l);
      }}
    />
  );
}
