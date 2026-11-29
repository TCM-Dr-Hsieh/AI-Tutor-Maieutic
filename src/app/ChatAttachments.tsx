// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 對話框的附件（SPEC §12.6）：輸入框上方等待送出的附件、訊息裡的附件（縮圖、文件），點一下放大或看轉好的文字。
 */
import { useEffect, useState } from "react";
import Modal from "../components/Modal";
import { attachmentLabel, classifyFile, KIND_LABEL, pageRanges, type Attachment } from "../attach/types";

/** 還沒送出的附件 */
export interface PendingFile {
  id: string;
  name: string;
  type: string;
  blob: Blob;
  /** 圖片的預覽網址（object URL） */
  preview?: string;
  sketch?: boolean;
}

export const KIND_ICON: Record<string, string> = { image: "🖼", pdf: "📕", docx: "📘", sheet: "📗", text: "📄", video: "🎬" };

export function PendingList(p: { files: PendingFile[]; onRemove(id: string): void }) {
  if (!p.files.length) return null;
  return (
    <div className="pending-files">
      {p.files.map((f) => {
        const kind = classifyFile(f.name, f.type) ?? "text";
        return (
          <span key={f.id} className="pending-file" title={f.name}>
            {f.preview ? <img src={f.preview} alt="" /> : <span className="pending-icon">{KIND_ICON[kind]}</span>}
            <span className="pending-name">{f.sketch ? "手寫草稿" : f.name}</span>
            <button type="button" className="icon-btn small" aria-label={`移除 ${f.name}`} onClick={() => p.onRemove(f.id)}>
              ✕
            </button>
          </span>
        );
      })}
    </div>
  );
}

export interface AttachmentAccessUi {
  /** 顯示用的網址（圖片、影片） */
  url(a: Attachment): Promise<string>;
  /** 文件轉好的文字（給學生確認 AI 讀到什麼） */
  text(a: Attachment): Promise<string>;
}

/** 訊息裡的附件：圖片縮圖、文件標籤 */
export function MessageAttachments(p: { items: Attachment[]; access?: AttachmentAccessUi }) {
  const [open, setOpen] = useState<Attachment | null>(null);
  return (
    <div className="msg-attachments">
      {p.items.map((a) =>
        a.kind === "image" ? (
          <button key={a.id} type="button" className="msg-thumb" onClick={() => setOpen(a)} title={`${a.sketch ? "手寫草稿" : a.name}（點一下放大）`}>
            <Thumb a={a} access={p.access} />
            {a.sketch && <span className="msg-thumb-tag">✏️</span>}
          </button>
        ) : (
          <button key={a.id} type="button" className="msg-doc" onClick={() => setOpen(a)} title={a.kind === "video" ? "點一下播放" : "點一下看 AI 讀到的內容"}>
            {KIND_ICON[a.kind]} {attachmentLabel(a)}
            {!!a.blankPages?.length && <span className="warn small">　第 {pageRanges(a.blankPages)} 頁沒有文字</span>}
          </button>
        ),
      )}
      {open && <AttachmentViewer a={open} access={p.access} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Thumb({ a, access }: { a: Attachment; access?: AttachmentAccessUi }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    access
      ?.url(a)
      .then((u) => alive && setUrl(u))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [a, access]);
  return url ? <img src={url} alt={a.name} /> : <span className="msg-thumb-empty">🖼</span>;
}

export function AttachmentViewer({ a, access, onClose }: { a: Attachment; access?: AttachmentAccessUi; onClose(): void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const job = a.kind === "image" || a.kind === "video" ? access?.url(a).then((u) => alive && setUrl(u)) : access?.text(a).then((t) => alive && setText(t));
    job?.catch((e: unknown) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [a, access]);
  return (
    <Modal title={`${a.kind === "image" ? (a.sketch ? "✏️ 手寫草稿" : "🖼 圖片") : `${KIND_ICON[a.kind]} ${KIND_LABEL[a.kind]}`}：${a.sketch ? "" : a.name}`} wide onClose={onClose}>
      {error && <p className="warn">{error}</p>}
      {a.kind === "image" ? (
        url ? <img className="attach-full" src={url} alt={a.name} /> : <p className="loading">載入中…</p>
      ) : a.kind === "video" ? (
        // 固定 16:9 的黑框：載入前後大小一樣，置中的視窗不會在影片載入時上下跳
        <div className="attach-video-frame">
          {url ? <video src={url} controls preload="metadata" playsInline /> : !error && <p className="loading">載入中…</p>}
        </div>
      ) : (
        <>
          <p className="muted small">這是 AI 讀到的內容（從原檔轉成文字）。哪一頁讀錯了，可以在對話裡告訴 AI，請它看那一頁的圖片。</p>
          {text === null ? <p className="loading">載入中…</p> : <pre className="attach-text">{text}</pre>}
        </>
      )}
    </Modal>
  );
}
