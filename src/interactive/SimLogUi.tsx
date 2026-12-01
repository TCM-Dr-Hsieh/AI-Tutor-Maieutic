// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 互動模擬的紀錄（SPEC §9.3）：
 * - 對話輸入框上方的「🧪 模擬的紀錄（3 筆）✕」：點開看每一筆，可以一筆一筆拿掉，✕ 全部拿掉；下一次送出時一起給 AI。
 * - 學生的訊息泡泡裡的「🧪 3 筆模擬紀錄」：點開看內容。
 */
import { useState, useSyncExternalStore } from "react";
import { clockOf, type SimLog, type SimReports } from "./reports";

export function SimLogChip(props: { reports: SimReports; disabled?: boolean }) {
  const { reports } = props;
  const snap = useSyncExternalStore(
    (fn) => reports.subscribe(fn),
    () => reports.get(),
  );
  const [open, setOpen] = useState(false);
  if (!snap.items.length) return null;
  return (
    <div className="simlog-chip">
      <div className="simlog-head">
        <button type="button" className="simlog-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)} title="下一次送出時，這些紀錄會跟著訊息給 AI">
          🧪 模擬的紀錄（{snap.items.length} 筆{snap.dropped ? `，較早的 ${snap.dropped} 筆已省略` : ""}）{open ? " ▴" : " ▾"}
        </button>
        <button type="button" className="icon-btn small" aria-label="全部拿掉" title="全部拿掉" disabled={props.disabled} onClick={() => reports.clear()}>
          ✕
        </button>
      </div>
      {open && (
        <ul className="simlog-list">
          {snap.items.map((r) => (
            <li key={r.id}>
              <span className="simlog-meta">
                〈{r.caption}〉{clockOf(r.at)}
              </span>{" "}
              <span className="simlog-text">{r.text}</span>
              <button type="button" className="icon-btn small" aria-label="拿掉這一筆" title="拿掉這一筆" disabled={props.disabled} onClick={() => reports.remove(r.id)}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SimLogView(props: { log: SimLog }) {
  const { log } = props;
  return (
    <details className="simlog-view">
      <summary>🧪 {log.items.length} 筆模擬紀錄</summary>
      <ul>
        {log.dropped > 0 && <li className="muted">（更早的 {log.dropped} 筆已省略）</li>}
        {log.items.map((r, i) => (
          <li key={i}>
            〈{r.caption}〉{clockOf(r.at)} {r.text}
          </li>
        ))}
      </ul>
    </details>
  );
}
