/** 版本歷史：每個 diff 點的來源、時間、差異；可以還原到某個版本（還原本身也是一個 diff 點）。 */
import { useMemo, useState } from "react";
import Modal from "./Modal";
import { SOURCE_LABEL, unifiedDiff, type Checkpoint } from "../lib/history";

export default function HistoryDialog(props: { checkpoints: Checkpoint[]; busy: boolean; onRestore(cp: Checkpoint): void; onClose(): void }) {
  const list = [...props.checkpoints].reverse();
  const [sel, setSel] = useState<number>(list[0]?.seq ?? 0);
  const idx = props.checkpoints.findIndex((c) => c.seq === sel);
  const cp = props.checkpoints[idx];
  const diff = useMemo(() => (cp ? unifiedDiff(idx > 0 ? props.checkpoints[idx - 1].text : "", cp.text, 3) : ""), [cp, idx, props.checkpoints]);
  return (
    <Modal title="🕘 版本歷史（diff 點）" wide onClose={props.onClose}>
      {list.length === 0 ? (
        <p className="muted">還沒有任何修改紀錄。</p>
      ) : (
        <div className="history">
          <ol className="history-list">
            {list.map((c) => (
              <li key={c.seq}>
                <button type="button" className={c.seq === sel ? "on" : ""} onClick={() => setSel(c.seq)}>
                  <span className={`src-pill src-${c.source}`}>{SOURCE_LABEL[c.source]}</span>
                  <span className="history-seq">#{c.seq}</span>
                  <span className="history-time">{new Date(c.time).toLocaleTimeString()}</span>
                  {c.note && <span className="history-note">{c.note}</span>}
                </button>
              </li>
            ))}
          </ol>
          <div className="history-detail">
            {cp && (
              <>
                <div className="history-actions">
                  <strong>
                    #{cp.seq}・{SOURCE_LABEL[cp.source]}
                  </strong>
                  <span className="muted small">{new Date(cp.time).toLocaleString()}</span>
                  <div className="spacer" />
                  <button
                    type="button"
                    className="btn small"
                    disabled={props.busy}
                    title={props.busy ? "AI 正在使用白板，請等它完成" : undefined}
                    onClick={() => {
                      if (props.busy) return;
                      if (confirm(`要把白板還原成 #${cp.seq} 的內容嗎？（目前內容仍保留在歷史中）`)) props.onRestore(cp);
                    }}
                  >
                    還原到這個版本
                  </button>
                </div>
                <pre className="diff">
                  {(diff || "（無文字差異）").split("\n").map((l, i) => (
                    <div key={i} className={l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : ""}>
                      {l || " "}
                    </div>
                  ))}
                </pre>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
