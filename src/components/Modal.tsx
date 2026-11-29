// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * 開著的對話視窗（後開的在最後）：只有最上面的那個處理 Esc、Tab。
 * 第 50 輪審查：設定視窗上面開了關窗提示時按 Esc，關掉的是底下的設定（剛輸入的內容被還原），提示還在——
 * 每個視窗都在 window 上聽按鍵，先開的先收到；而且原本每次重畫都重新註冊，這一次的按鍵輪不到上面的視窗
 */
const openModals: object[] = [];

/**
 * 對話視窗。打開時把焦點移進視窗（Enter／空白鍵不會再按到後面的按鈕，例如同意視窗開著時又按到家教按鈕），
 * Tab 只在視窗裡循環；關閉時焦點還在視窗裡的話，放回打開前的位置。
 */
export default function Modal(props: {
  title: string;
  onClose(): void;
  children: ReactNode;
  wide?: boolean;
  /** 另外加在視窗上的 class（例如設定視窗的寬度） */
  className?: string;
  footer?: ReactNode;
  closeOnBackdrop?: boolean;
  /** 處理中（例如刪除正在等存檔）：Esc、右上角的關閉、點背景都不能關（第三輪審查） */
  locked?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // 按鍵的處理只註冊一次，用最新的 props
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const box = ref.current;
    const before = document.activeElement as HTMLElement | null;
    // 視窗裡的輸入框已經自動取得焦點時不搶
    if (box && !box.contains(document.activeElement)) box.focus();
    return () => {
      const now = document.activeElement;
      // 焦點已經被別處拿走（例如插入公式後回到白板）就不動
      const lost = !now || now === document.body || (box?.contains(now) ?? false);
      if (lost && before?.isConnected) before.focus();
    };
  }, []);

  // 處理中（按鈕都停用）：剛才按的按鈕被停用後焦點會掉到 body，拉回視窗，免得 Tab 跑到背景（第四輪審查）
  useEffect(() => {
    const box = ref.current;
    if (!props.locked || !box) return;
    const active = document.activeElement as HTMLElement | null;
    if (!active || !box.contains(active) || (active as HTMLButtonElement).disabled) box.focus();
  }, [props.locked]);

  useEffect(() => {
    const me = {};
    openModals.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (openModals[openModals.length - 1] !== me) return;
      const props = propsRef.current;
      if (e.key === "Escape" && !props.locked) props.onClose();
      const box = ref.current;
      if (e.key !== "Tab" || !box) return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)];
      // 沒有可以按的（處理中，按鈕都停用）：Tab、Shift+Tab 都留在視窗本身，不能跑到背景（第四輪審查）
      if (!items.length) {
        e.preventDefault();
        box.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!box.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && (active === first || active === box)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      openModals.splice(openModals.indexOf(me), 1);
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => props.closeOnBackdrop !== false && !props.locked && e.target === e.currentTarget && props.onClose()}>
      <div ref={ref} tabIndex={-1} className={`modal ${props.wide ? "wide" : ""} ${props.className ?? ""}`} role="dialog" aria-modal="true" aria-label={props.title}>
        <div className="modal-head">
          <h3>{props.title}</h3>
          <button type="button" className="icon-btn" onClick={props.onClose} disabled={props.locked} aria-label="關閉">
            ✕
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}
