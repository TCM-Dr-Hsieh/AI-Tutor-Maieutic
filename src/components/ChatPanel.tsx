/** 右側：白板 AI agent 對話視窗。 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { renderMarkdown } from "../lib/markdown";
import type { AgentTraceItem, ChatMessage } from "../lib/workspace";
import { QUICK_PROMPTS } from "../agent/prompt";
import type { AgentMode } from "../agent/tools";

export interface ChatPanelProps {
  messages: ChatMessage[];
  busy: boolean;
  liveTrace: AgentTraceItem[];
  hasKey: boolean;
  onSend(text: string, mode: AgentMode): void;
  onStop(): void;
  onClose?(): void;
}

function Trace({ items, open }: { items: AgentTraceItem[]; open?: boolean }) {
  if (!items.length) return null;
  return (
    <details className="trace" open={open}>
      <summary>AI 做了什麼（{items.filter((i) => i.kind === "tool").length} 個動作）</summary>
      <ol>
        {items.map((t, i) => (
          <li key={i} className={`trace-${t.kind}`}>
            <div className="trace-title">
              {t.kind === "thinking" ? "💭" : t.kind === "tool" ? "🔧" : t.kind === "error" ? "⚠" : "✓"} {t.title}
            </div>
            {t.detail && (
              <details>
                <summary>細節</summary>
                <pre>{t.detail}</pre>
              </details>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

export default function ChatPanel(p: ChatPanelProps) {
  const [text, setText] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [p.messages.length, p.liveTrace.length, p.busy]);
  useEffect(() => {
    if (!p.busy) setText((t) => t);
  }, [p.busy]);

  const send = () => {
    const t = text.trim();
    if (!t || p.busy) return;
    p.onSend(t, "chat");
    setText("");
  };

  return (
    <aside className="chat" aria-label="AI 對話">
      <div className="chat-head">
        <div>
          <div className="chat-title">🤖 白板 AI 家教</div>
          <div className="muted tiny">一步一步陪你解題，不會直接給答案</div>
        </div>
        {p.onClose && (
          <button type="button" className="icon-btn" onClick={p.onClose} aria-label="關閉對話">
            ✕
          </button>
        )}
      </div>
      <div className="chat-list" ref={listRef}>
        {p.messages.length === 0 && (
          <div className="chat-empty">
            <p>先自己讀題、在白板上寫寫看。</p>
            <p>卡住的時候，按下面的按鈕：</p>
            <ul>
              <li>💡 只要一點提示（白板不會被改）</li>
              <li>✍️ 讓 AI 在白板上寫「下一步」，並說明思路</li>
            </ul>
            {!p.hasKey && <p className="warn">尚未設定 API 金鑰：請到左下角「設定」。</p>}
          </div>
        )}
        {p.messages.map((m) => (
          <div key={m.id} className={`msg msg-${m.role} ${m.error ? "msg-error" : ""}`}>
            {m.role === "user" ? (
              <div className="bubble">
                {m.mode && m.mode !== "chat" && <span className="mode-tag">{m.mode === "hint" ? "💡" : m.mode === "step" ? "✍️" : "📖"}</span>}
                {m.text}
              </div>
            ) : (
              <div className="bubble">
                <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
                {m.trace && <Trace items={m.trace} />}
              </div>
            )}
          </div>
        ))}
        {p.busy && (
          <div className="msg msg-assistant">
            <div className="bubble thinking">
              <span className="dots">
                <i />
                <i />
                <i />
              </span>{" "}
              {p.liveTrace.length ? p.liveTrace[p.liveTrace.length - 1].title : "思考中…"}
              <Trace items={p.liveTrace} />
            </div>
          </div>
        )}
      </div>
      <div className="quick">
        <button type="button" disabled={p.busy} onClick={() => p.onSend(QUICK_PROMPTS.hint, "hint")}>
          💡 {QUICK_PROMPTS.hint}
        </button>
        <button type="button" disabled={p.busy} onClick={() => p.onSend(QUICK_PROMPTS.step, "step")}>
          ✍️ {QUICK_PROMPTS.step}
        </button>
        <button
          type="button"
          className="reveal"
          disabled={p.busy}
          onClick={() => confirm("確定要看完整詳解嗎？建議先自己試試看，或先要一點提示。") && p.onSend(QUICK_PROMPTS.reveal, "reveal")}
        >
          📖 看完整詳解
        </button>
      </div>
      <div className="composer">
        <textarea
          value={text}
          rows={2}
          placeholder="問 AI 家教…（Enter 送出，Shift+Enter 換行）"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        {p.busy ? (
          <button type="button" className="btn danger" onClick={p.onStop}>
            停止
          </button>
        ) : (
          <button type="button" className="btn primary" onClick={send} disabled={!text.trim()}>
            送出
          </button>
        )}
      </div>
    </aside>
  );
}
