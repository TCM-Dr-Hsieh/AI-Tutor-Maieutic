import { useEffect, useRef, type ReactNode } from "react";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * 對話視窗。打開時把焦點移進視窗（Enter／空白鍵不會再按到後面的按鈕，例如同意視窗開著時又按到家教按鈕），
 * Tab 只在視窗裡循環；關閉時焦點還在視窗裡的話，放回打開前的位置。
 */
export default function Modal(props: { title: string; onClose(): void; children: ReactNode; wide?: boolean; footer?: ReactNode; closeOnBackdrop?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
      const box = ref.current;
      if (e.key !== "Tab" || !box) return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) return;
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
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => props.closeOnBackdrop !== false && e.target === e.currentTarget && props.onClose()}>
      <div ref={ref} tabIndex={-1} className={`modal ${props.wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={props.title}>
        <div className="modal-head">
          <h3>{props.title}</h3>
          <button type="button" className="icon-btn" onClick={props.onClose} aria-label="關閉">
            ✕
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}
