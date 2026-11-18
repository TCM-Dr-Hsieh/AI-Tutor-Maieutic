/**
 * 右側：AI 家教對話。快捷按鈕依 session 類型而不同（教學筆記、經典題目），由呼叫端提供。
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import { renderMarkdown } from "../lib/markdown";
import type { AgentTraceItem, ChatMessage, RedPenSummary } from "../session/types";
import { MARK_ICON, MARK_LABEL, SEVERITY_LABEL, summaryText } from "../session/annotations";
import AssessmentCard from "./AssessmentCard";

export interface QuickAction {
  id: string;
  icon: string;
  label: string;
  /** 說明（滑鼠移上去時顯示） */
  title?: string;
  disabled?: boolean;
  /** 需要確認的動作（例如看完整詳解）以不同顏色顯示 */
  caution?: boolean;
}

export interface ChatPanelProps {
  title: string;
  subtitle: string;
  /** 還沒有對話時顯示的說明 */
  intro: ReactNode;
  messages: ChatMessage[];
  busy: boolean;
  /** 進行中的工作（例如評分）沒有 trace 時顯示的文字 */
  busyLabel?: string;
  liveTrace: AgentTraceItem[];
  hasKey: boolean;
  actions: QuickAction[];
  /** 使用者訊息前面的小圖示（依模式） */
  modeIcon: Record<string, string>;
  onAction(id: string): void;
  onSend(text: string): void;
  onStop(): void;
  onClose?(): void;
  /** 紅筆卡片：跳到白板上的那個標記 */
  onJumpMark?(id: string): void;
  /** 對話上方的狀態列（例如「口試中」） */
  banner?: ReactNode;
  /** 標題旁的小標示（例如「🛡 嚴格模式」「🆓 免費模式」） */
  badges?: string[];
  /** 輸入框的提示文字 */
  placeholder?: string;
  /** 點了回覆裡的 #go/ 連結（學習總導師：跳到某一講、某一題） */
  onLink?(href: string): void;
}

/** 學習總導師寫入學習者畫像：顯示寫了什麼 */
function ProfileChip({ updates }: { updates: NonNullable<ChatMessage["profile"]> }) {
  return (
    <>
      {updates.map((u, i) => (
        <details key={i} className="profile-chip">
          <summary>🧑 {u.mode === "append" ? "已更新學習者畫像" : `已整理學習者畫像（${u.before} → ${u.after} 字）`}</summary>
          <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(u.text) }} />
        </details>
      ))}
    </>
  );
}

/** 嚴格模式：這一輪寫白板的審查結果 */
function ReviewChip({ review }: { review: NonNullable<ChatMessage["review"]> }) {
  const blocked = review.passed === 0;
  const text = blocked
    ? review.errors && !review.rejected
      ? "🛡 審查員沒有回應，沒有寫入"
      : "🛡 未通過，沒有寫入"
    : review.rejected
      ? `🛡 已審查（重寫 ${review.rejected} 次）`
      : "🛡 已審查";
  return (
    <div className={`review-chip ${blocked ? "blocked" : ""}`} title="嚴格模式：家教寫上白板的內容先經過內容審查員對照講義或詳解；展開「AI 做了什麼」可以看審查意見">
      {text}
    </div>
  );
}

/** 紅筆批改的結果：摘要＋每個標記（點一下跳到白板上的位置） */
function RedPenCard(props: { summary: RedPenSummary; onJump?(id: string): void }) {
  const { summary } = props;
  return (
    <div className="redpen-card">
      <div className="redpen-card-head">
        {t("redpen.cardTitle")}
        {summary.trigger === "assess" ? "（評分前）" : ""}
      </div>
      <div className="small">{summaryText(summary.items)}</div>
      {summary.items.length > 0 && (
        <ol className="redpen-card-list">
          {summary.items.map((it) => (
            <li key={it.id}>
              <button type="button" onClick={() => props.onJump?.(it.id)} title="跳到白板上的這個標記">
                <span className="redpen-num">{MARK_ICON[it.type]}</span>
                <span className="redpen-body">
                  <span className="redpen-tag">
                    {MARK_LABEL[it.type]}
                    {it.severity ? `（${SEVERITY_LABEL[it.severity]}）` : ""}　{t("redpen.line", { line: it.line })}
                  </span>
                  <span className="redpen-quote">「{it.quote}」</span>
                  {it.comment && <span className="redpen-comment">{it.comment}</span>}
                  {it.suggestion && <span className="redpen-comment">可以補：{it.suggestion}</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Trace({ items, open }: { items: AgentTraceItem[]; open?: boolean }) {
  if (!items.length) return null;
  return (
    <details className="trace" open={open}>
      <summary>{t("chat.trace", { n: items.filter((i) => i.kind === "tool").length })}</summary>
      <ol>
        {items.map((it, i) => (
          <li key={i} className={`trace-${it.kind}`}>
            <div className="trace-title">
              {it.kind === "thinking" ? "💭" : it.kind === "tool" ? "🔧" : it.kind === "error" ? "⚠" : "✓"} {it.title}
            </div>
            {it.detail && (
              <details>
                <summary>{t("chat.detail")}</summary>
                <pre>{it.detail}</pre>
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

  const send = () => {
    const v = text.trim();
    if (!v || p.busy) return;
    p.onSend(v);
    setText("");
  };

  return (
    <aside className="chat" aria-label={p.title}>
      <div className="chat-head">
        <div>
          <div className="chat-title">
            {p.title}
            {p.badges?.map((b) => (
              <span key={b} className="chat-badge">
                {b}
              </span>
            ))}
          </div>
          <div className="muted tiny">{p.subtitle}</div>
        </div>
        {p.onClose && (
          <button type="button" className="icon-btn chat-close" onClick={p.onClose} aria-label={t("common.close")}>
            ✕
          </button>
        )}
      </div>
      {p.banner}
      <div
        className="chat-list"
        ref={listRef}
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest("a");
          const href = a?.getAttribute("href") ?? "";
          if (!href.startsWith("#go/")) return;
          e.preventDefault();
          if (!p.busy) p.onLink?.(href);
        }}
      >
        {p.messages.length === 0 && (
          <div className="chat-empty">
            {p.intro}
            {!p.hasKey && <p className="warn">{t("chat.noKey")}</p>}
          </div>
        )}
        {p.messages.map((m) => (
          <div key={m.id} className={`msg msg-${m.role} ${m.error ? "msg-error" : ""} ${m.quiz ? "msg-quiz" : ""}`}>
            {m.role === "user" ? (
              <div className="bubble">
                {m.mode && p.modeIcon[m.mode] && <span className="mode-tag">{p.modeIcon[m.mode]}</span>}
                {m.quiz && <span className="mode-tag">🙋</span>}
                {m.text}
              </div>
            ) : m.quiz ? (
              // 口試官的題目、回饋與摘要
              <div className={`bubble examiner ${m.quiz.result ? `quiz-${m.quiz.result}` : ""}`}>
                <div className="examiner-name">{t("quiz.examiner")}</div>
                <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
              </div>
            ) : m.assessment ? (
              <AssessmentCard record={m.assessment} />
            ) : m.redPen && m.redPen.trigger !== "agent" ? (
              // 🖍 按鈕、評分前的批改：只顯示卡片（文字版留給匯出）
              <RedPenCard summary={m.redPen} onJump={p.onJumpMark} />
            ) : (
              <div className="bubble">
                {m.review && <ReviewChip review={m.review} />}
                <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
                {m.redPen && <RedPenCard summary={m.redPen} onJump={p.onJumpMark} />}
                {m.profile && <ProfileChip updates={m.profile} />}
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
              {p.liveTrace.length ? p.liveTrace[p.liveTrace.length - 1].title : (p.busyLabel ?? t("chat.thinking"))}
              <Trace items={p.liveTrace} />
            </div>
          </div>
        )}
      </div>
      <div className="quick">
        {p.actions.map((a) => (
          <button key={a.id} type="button" className={a.caution ? "reveal" : ""} disabled={p.busy || a.disabled} title={a.title} onClick={() => p.onAction(a.id)}>
            {a.icon} {a.label}
          </button>
        ))}
      </div>
      <div className="composer">
        <textarea
          value={text}
          rows={2}
          placeholder={p.placeholder ?? t("chat.placeholder")}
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
            {t("chat.stop")}
          </button>
        ) : (
          <button type="button" className="btn primary" onClick={send} disabled={!text.trim()}>
            {t("chat.send")}
          </button>
        )}
      </div>
    </aside>
  );
}
