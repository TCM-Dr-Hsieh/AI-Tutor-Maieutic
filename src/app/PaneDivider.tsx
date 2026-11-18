/**
 * 可拖曳的分界線（SPEC §7.3）：「左欄｜主畫面」與「主畫面｜對話框」。
 * 寬度存成 CSS 變數（--side-w、--chat-w）並記在這台裝置；按兩下還原預設（依螢幕寬度的預設值）。
 * 窄螢幕的抽屜模式不顯示分界線。
 */
import { useEffect, useRef } from "react";

const KEY = "wb.layout.v1";

export interface Layout {
  side?: number;
  chat?: number;
  /** 左欄收起 */
  collapsed?: boolean;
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

export function clampWidth(which: "side" | "chat", px: number, room: number): number {
  const { min, max } = LIMITS[which];
  return Math.round(Math.max(min, Math.min(max, room - MIN_MAIN, px)));
}

export default function PaneDivider(props: { which: "side" | "chat" }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number } | null>(null);

  useEffect(() => () => void (drag.current = null), []);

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
