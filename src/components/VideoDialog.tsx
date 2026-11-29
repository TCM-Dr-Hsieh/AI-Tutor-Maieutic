// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 「🎬 影片」視窗（SPEC §9.2）：在白板插入（或修改）一段影片。
 *
 * 來源：電腦裡的影片檔（複製進 media/）、這一講的影片（學習包的影片檔複製進 media/，線上影片照網址）、
 * 對話附件的影片（直接引用 attachments/ 裡的檔案）、線上影片網址。可以設定說明與開始、結束時間。
 */
import { useEffect, useRef, useState } from "react";
import Modal from "./Modal";
import { isOnlineVideoUrl, isVideoFile, MAX_VIDEO_BYTES, parseClock, rangeText, timeText, type VideoRef } from "../figure/video";
import { explicitRange, splitOwnRange } from "../pack/onlineVideo";

type MediaUrl = { url: string; release(): void };

/** 這一講學習包裡的一支影片 */
export interface PackVideoChoice {
  label: string;
  /** 本機影片：學習包內的路徑 */
  path?: string;
  /** 線上影片的網址與起訖 */
  url?: string;
  start?: number;
  end?: number;
}

/** 這一刷（或總導師對話）對話附件裡的影片：path 相對於那個資料夾 */
export interface AttachmentVideoChoice {
  path: string;
  name: string;
}

/** 白板影片需要的存取（SessionView、MentorView 提供） */
export interface WhiteboardVideo {
  /** 白板上本機影片（相對於這一刷資料夾）的播放網址；檔案不存在回傳 null */
  media(path: string): Promise<MediaUrl | null>;
  /** 電腦裡的影片檔：存進 media/，回傳相對路徑 */
  importFile(file: File): Promise<string>;
  /** 這一講學習包的影片（沒有講義時不提供） */
  packVideos?(): Promise<PackVideoChoice[]>;
  /** 學習包影片的播放網址（預覽用） */
  packMedia?(path: string): Promise<MediaUrl | null>;
  /** 學習包的影片檔複製進 media/（同一支只複製一次），回傳相對路徑 */
  importPack?(path: string): Promise<string>;
  /** 對話附件裡的影片 */
  attachmentVideos?(): AttachmentVideoChoice[];
}

type Tab = "keep" | "file" | "pack" | "attachment" | "url";
type Field = "caption" | "start" | "end";
const FIELDS: Field[] = ["caption", "start", "end"];

/** 時間 → 欄位的文字（沒有就空白） */
const field = (t: number | undefined) => (t ? timeText(t) : "");

/**
 * 線上影片實際的範圍：學習包寫的起訖加上網址自己帶的時間（例如 Vimeo 的 #t=…&end=…）。
 * 白板上的網址不帶時間，範圍都放在欄位裡，所以先帶進欄位（Q63）。
 */
const choiceRange = (c: PackVideoChoice): { start?: number; end?: number } => (c.url ? explicitRange(c.url, c.start, c.end) : {});

/** 學習包的一支影片自動帶入的值：線上影片帶入實際的起訖；影片檔沒有起訖 */
const choiceAuto = (c: PackVideoChoice): Partial<Record<Field, string>> => {
  const r = choiceRange(c);
  return { caption: c.label, start: field(r.start), end: field(r.end) };
};

/** 貼上的網址自己帶的時間：帶進欄位（存檔時網址的時間會拿掉，不會默默不見） */
const urlAuto = (url: string): Partial<Record<Field, string>> => {
  const own = splitOwnRange(url.trim());
  return { start: field(own.start), end: field(own.end) };
};

const baseName = (name: string) => name.replace(/\.[^.]+$/, "");

export default function VideoDialog(props: { source: WhiteboardVideo; initial?: VideoRef; file?: File; /** 丟出錯誤時視窗留著、顯示錯誤 */ onSave(ref: VideoRef): void; onClose(): void }) {
  const { source, initial } = props;
  const [tab, setTab] = useState<Tab>(initial ? "keep" : "file");
  const [file, setFile] = useState<File | null>(props.file ?? null);
  const [pack, setPack] = useState<PackVideoChoice[] | "loading" | string | null>(null);
  const [packPick, setPackPick] = useState(-1);
  const attachments = source.attachmentVideos?.() ?? [];
  const [attPick, setAttPick] = useState(-1);
  const [url, setUrl] = useState(initial?.online ? initial.src : "");
  const [caption, setCaption] = useState(initial?.caption ?? (props.file ? baseName(props.file.name) : ""));
  // 時間寫到 0.1 秒（只改說明再存檔，原本的 12.6 秒不會變成 12 秒）
  const [startText, setStartText] = useState(initial?.start ? timeText(initial.start) : "");
  const [endText, setEndText] = useState(initial?.end ? timeText(initial.end) : "");
  /**
   * 使用者動過的欄位（打字、修改、清空、設為開始／結束）：之後選別支影片、換分頁都不再自動填（SPEC §9.2）。
   * 修改既有影片時，原本的說明與起訖都算使用者的。
   */
  const owned = useRef(new Set<Field>(initial ? FIELDS : []));
  const setters: Record<Field, (v: string) => void> = { caption: setCaption, start: setStartText, end: setEndText };
  /** 使用者自己改 */
  const userEdit = (f: Field, v: string) => {
    owned.current.add(f);
    setters[f](v);
  };
  /** 自動帶入：使用者沒動過的欄位換成這些值（沒給的清空，不留上一支的） */
  const applyAuto = (v: Partial<Record<Field, string>>) => {
    for (const f of FIELDS) if (!owned.current.has(f)) setters[f](v[f] ?? "");
  };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  /** 已經複製進 media/ 的（存檔失敗後再按一次不會再複製一份） */
  const imported = useRef(new Map<File | string, string>());
  const [preview, setPreview] = useState<string | null>(null);

  // 這一講的影片：切到這個分頁時才讀
  useEffect(() => {
    if (tab !== "pack" || pack !== null || !source.packVideos) return;
    setPack("loading");
    source.packVideos().then(
      (list) => setPack(list),
      (e: unknown) => setPack(`讀不到這一講的影片：${(e as Error).message}`),
    );
  }, [tab, pack, source]);

  const packChoice = Array.isArray(pack) ? pack[packPick] : undefined;
  const attChoice = attachments[attPick];

  // 預覽（本機影片）：用來找開始、結束的時間
  useEffect(() => {
    let gone = false;
    let made: MediaUrl | null = null;
    const use = (m: MediaUrl | null) => {
      if (gone) return m?.release();
      made = m;
      setPreview(m?.url ?? null);
    };
    setPreview(null);
    if (tab === "file" && file) {
      const u = URL.createObjectURL(file);
      use({ url: u, release: () => URL.revokeObjectURL(u) });
    } else if (tab === "keep" && initial && !initial.online) void source.media(initial.src).then(use, () => use(null));
    else if (tab === "attachment" && attChoice) void source.media(attChoice.path).then(use, () => use(null));
    else if (tab === "pack" && packChoice?.path && source.packMedia) void source.packMedia(packChoice.path).then(use, () => use(null));
    return () => {
      gone = true;
      made?.release();
    };
  }, [tab, file, attChoice, packChoice, initial, source]);

  // 開始時間：預覽載入後跳過去
  useEffect(() => {
    const v = videoRef.current;
    const s = parseClock(startText);
    if (!v || !preview || typeof s !== "number") return;
    const go = () => (v.currentTime = s);
    if (v.readyState >= 1) go();
    else v.addEventListener("loadedmetadata", go, { once: true });
    // 只在換影片時跳；之後讓使用者自己拖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview]);

  const pickFile = (f: File | undefined) => {
    if (!f) return;
    setErr(null);
    if (!isVideoFile(f.name)) return setErr(`「${f.name}」不是 App 能播放的影片（支援 MP4、WebM、M4V）。`);
    if (f.size > MAX_VIDEO_BYTES) return setErr(`「${f.name}」超過 ${MAX_VIDEO_BYTES / 1024 / 1024} MB，請先剪短或壓縮。`);
    setFile(f);
    applyAuto({ caption: baseName(f.name) });
  };

  const pickPack = (i: number) => {
    setPackPick(i);
    const c = Array.isArray(pack) ? pack[i] : undefined;
    if (c) applyAuto(choiceAuto(c));
  };

  /** 換來源分頁：自動帶入的值換成那個分頁目前選的（沒有選就清空），不帶到新來源 */
  const switchTab = (t: Tab) => {
    setTab(t);
    setErr(null);
    if (t === "keep") return;
    applyAuto(
      t === "file" && file
        ? { caption: baseName(file.name) }
        : t === "pack" && packChoice
          ? choiceAuto(packChoice)
          : t === "attachment" && attChoice
            ? { caption: baseName(attChoice.name) }
            : t === "url"
              ? urlAuto(url)
              : {},
    );
  };

  const start = parseClock(startText);
  const end = parseClock(endText);
  const rangeErr =
    start === null || end === null
      ? "時間的格式是 分:秒（例如 1:30、1:30.5）或秒數。"
      : start !== undefined && end !== undefined && end <= start
        ? "結束時間要在開始時間之後。"
        : null;
  const onlineUrl = tab === "url" ? url.trim() : tab === "pack" && packChoice?.url ? packChoice.url : tab === "keep" && initial?.online ? initial.src : "";
  const ready =
    !rangeErr &&
    !busy &&
    (tab === "keep" ? !!initial : tab === "file" ? !!file : tab === "pack" ? !!packChoice : tab === "attachment" ? !!attChoice : isOnlineVideoUrl(url.trim()));
  const urlErr = tab === "url" && url.trim() && !isOnlineVideoUrl(url.trim()) ? "請貼上 YouTube、Vimeo、Bilibili 的影片網址，或直接的影音檔網址（.mp4、.webm）。" : null;

  const setAt = (which: "start" | "end") => {
    const v = videoRef.current;
    if (!v) return;
    // 整秒寫成 1:30，不是整秒寫到 0.1 秒（1:30.5）
    userEdit(which, timeText(v.currentTime));
  };

  async function save() {
    setErr(null);
    setBusy(true);
    try {
      let ref: VideoRef;
      const range = { ...(start ? { start } : {}), ...(end ? { end } : {}) };
      // 網址拿掉自己帶的時間：範圍只看欄位（清空結束就是看到最後；Q63）
      if (onlineUrl) ref = { caption: caption.trim(), src: splitOwnRange(onlineUrl).url, online: true, ...range };
      else {
        let src: string;
        if (tab === "keep") src = initial!.src;
        else if (tab === "attachment") src = attChoice!.path;
        else {
          const key = tab === "file" ? file! : packChoice!.path!;
          const done = imported.current.get(key);
          if (done) src = done;
          else {
            if (tab === "pack" && !source.importPack) throw new Error("這裡不能插入學習包的影片");
            src = tab === "file" ? await source.importFile(file!) : await source.importPack!(packChoice!.path!);
            imported.current.set(key, src);
          }
        }
        ref = { caption: caption.trim(), src, online: false, ...range };
      }
      props.onSave(ref);
    } catch (e) {
      setErr((e as Error).message || String(e));
      setBusy(false);
    }
  }

  const tabBtn = (id: Tab, label: string) => (
    <button type="button" className={tab === id ? "on" : ""} onClick={() => switchTab(id)} disabled={busy}>
      {label}
    </button>
  );

  return (
    <Modal
      title={initial ? "🎬 修改影片" : "🎬 插入影片"}
      onClose={() => !busy && props.onClose()}
      closeOnBackdrop={false}
      wide
      footer={
        <>
          {busy && <span className="muted small">{tab === "file" || tab === "pack" ? "複製影片中…" : "處理中…"}</span>}
          <div className="spacer" />
          <button type="button" className="btn" onClick={props.onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={!ready} onClick={() => void save()}>
            完成並存檔
          </button>
        </>
      }
    >
      <div className="tabs">
        {initial && tabBtn("keep", "目前的影片")}
        {tabBtn("file", "💻 電腦裡的影片檔")}
        {source.packVideos && tabBtn("pack", "📘 這一講的影片")}
        {attachments.length > 0 && tabBtn("attachment", "📎 對話附件")}
        {tabBtn("url", "🔗 線上影片網址")}
      </div>

      {tab === "keep" && initial && <p className="small">{initial.online ? `🔗 ${initial.src}` : `🎬 ${initial.src}`}</p>}
      {tab === "file" && (
        <div className="video-pick">
          <label className="btn">
            選擇影片檔…
            <input type="file" accept="video/mp4,video/webm,.mp4,.webm,.m4v" hidden onChange={(e) => (pickFile(e.target.files?.[0]), (e.target.value = ""))} />
          </label>
          <span className="small">{file ? `${file.name}（${(file.size / 1024 / 1024).toFixed(1)} MB）` : "MP4、WebM、M4V，500 MB 以內；會複製一份存進這一刷。"}</span>
        </div>
      )}
      {tab === "pack" && (
        <div className="video-choices">
          {pack === "loading" && <p className="muted small">讀取中…</p>}
          {typeof pack === "string" && pack !== "loading" && <p className="warn small">{pack}</p>}
          {Array.isArray(pack) && !pack.length && <p className="muted small">這一講沒有影片檔或線上影片（旁白投影片不能插入）。</p>}
          {Array.isArray(pack) &&
            pack.map((c, i) => (
              <label key={i} className="inline-check">
                <input type="radio" name="pack-video" checked={packPick === i} onChange={() => pickPack(i)} /> {c.url ? "🔗" : "🎬"} {c.label}
                {c.url && rangeText(choiceRange(c).start, choiceRange(c).end) ? (
                  <span className="muted small">（{rangeText(choiceRange(c).start, choiceRange(c).end)}）</span>
                ) : null}
              </label>
            ))}
        </div>
      )}
      {tab === "attachment" && (
        <div className="video-choices">
          {attachments.map((a, i) => (
            <label key={a.path} className="inline-check">
              <input type="radio" name="att-video" checked={attPick === i} onChange={() => (setAttPick(i), applyAuto({ caption: baseName(a.name) }))} /> 📎 {a.name}
            </label>
          ))}
        </div>
      )}
      {tab === "url" && (
        <input
          className="full"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            applyAuto(urlAuto(e.target.value));
          }}
          placeholder="https://www.youtube.com/watch?v=…"
          autoFocus
        />
      )}

      {preview && (
        <div className="video-preview">
          <video ref={videoRef} src={preview} controls preload="metadata" playsInline />
          <div className="row">
            <button type="button" className="btn small" onClick={() => setAt("start")}>
              ⏮ 設為開始
            </button>
            <button type="button" className="btn small" onClick={() => setAt("end")}>
              ⏭ 設為結束
            </button>
          </div>
        </div>
      )}
      {onlineUrl && <p className="muted small">線上影片不嵌入 App，按白板上的 ↗ 會用系統瀏覽器打開，並盡量從開始時間播起。</p>}

      <div className="video-fields">
        <label>
          說明
          <input value={caption} onChange={(e) => userEdit("caption", e.target.value)} placeholder="這段影片在講什麼" />
        </label>
        <label>
          開始
          <input value={startText} onChange={(e) => userEdit("start", e.target.value)} placeholder="0:00" inputMode="decimal" />
        </label>
        <label>
          結束
          <input value={endText} onChange={(e) => userEdit("end", e.target.value)} placeholder="（看到最後）" inputMode="decimal" />
        </label>
      </div>
      {(rangeErr || urlErr || err) && <p className="warn small">{rangeErr ?? urlErr ?? err}</p>}
    </Modal>
  );
}
