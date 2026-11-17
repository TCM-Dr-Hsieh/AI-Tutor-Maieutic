/** 教學影片頁：依 video.json 顯示旁白投影片、影片檔或線上影片（多個時可切換，第一個是預設）。 */
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { resolveInside } from "../pack/markdown";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { mediaUrl, type FileStore } from "../storage/fs";
import SlidesPlayer from "./SlidesPlayer";
import { formatClock, loadSlidesDeck, loadVideoItems, urlWithStart, type SlidesDeck, type VideoItem } from "./video";

export default function VideoPage(props: { store: FileStore; projectId: string; lectureDir: string; language: string }) {
  const [items, setItems] = useState<VideoItem[] | null>(null);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setItems(null);
    setActive(0);
    loadVideoItems(props.store, props.projectId, props.lectureDir)
      .then(setItems)
      .catch((e: unknown) => setError((e as Error).message));
  }, [props.store, props.projectId, props.lectureDir]);

  if (error) return <p className="warn">{t("video.error", { message: error })}</p>;
  if (!items) return <p className="muted">{t("video.loading")}</p>;
  if (!items.length) return <p className="muted">{t("video.none")}</p>;
  const item = items[Math.min(active, items.length - 1)];

  return (
    <div className="video-page">
      {items.length > 1 && (
        <div className="video-tabs" role="tablist">
          {items.map((it, i) => (
            <button key={i} type="button" role="tab" aria-selected={i === active} className={`chip ${i === active ? "on" : ""}`} onClick={() => setActive(i)}>
              {t(`video.kind.${it.kind}`)}
            </button>
          ))}
        </div>
      )}
      {item.kind === "slides" && <SlidesItem {...props} item={item} />}
      {item.kind === "file" && <FileItem {...props} item={item} />}
      {item.kind === "online" && <OnlineItem item={item} />}
    </div>
  );
}

function SlidesItem(props: { store: FileStore; projectId: string; lectureDir: string; language: string; item: Extract<VideoItem, { kind: "slides" }> }) {
  const [deck, setDeck] = useState<SlidesDeck | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDeck(null);
    loadSlidesDeck(props.store, props.projectId, props.lectureDir, props.item)
      .then(setDeck)
      .catch((e: unknown) => setError((e as Error).message));
  }, [props.store, props.projectId, props.lectureDir, props.item]);
  if (error) return <p className="warn">{t("video.error", { message: error })}</p>;
  if (!deck) return <p className="muted">{t("video.loading")}</p>;
  return <SlidesPlayer store={props.store} projectId={props.projectId} deck={deck} language={props.language} />;
}

function FileItem(props: { store: FileStore; projectId: string; lectureDir: string; language: string; item: Extract<VideoItem, { kind: "file" }> }) {
  const [urls, setUrls] = useState<{ video: string; vtt?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const made: Array<() => void> = [];
    (async () => {
      const vdir = `${props.lectureDir}/video`;
      const vpath = resolveInside(vdir, props.item.path);
      if (!vpath) throw new Error("影片路徑不合法");
      const type = vpath.endsWith(".webm") ? "video/webm" : "video/mp4";
      // 桌面版：asset 協定從磁碟串流，大型影片不讀進記憶體
      const v = await mediaUrl(props.store, packPath(props.projectId, vpath), type);
      made.push(v.release);
      const video = v.url;
      let vtt: string | undefined;
      const spath = props.item.subtitles ? resolveInside(vdir, props.item.subtitles) : null;
      if (spath) {
        // 字幕檔很小，用 Blob 網址（避免 asset 協定的 MIME 類型問題）
        vtt = URL.createObjectURL(await props.store.readBlob(packPath(props.projectId, spath), "text/vtt"));
        const u = vtt;
        made.push(() => URL.revokeObjectURL(u));
      }
      if (!cancelled) setUrls({ video, vtt });
    })().catch((e: unknown) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
      made.forEach((release) => release());
    };
  }, [props.store, props.projectId, props.lectureDir, props.item]);
  if (error) return <p className="warn">{t("video.error", { message: error })}</p>;
  if (!urls) return <p className="muted">{t("video.loading")}</p>;
  return (
    // #t=0.1：先解出第一個畫面當封面（只載入 metadata 時畫面會是全黑）
    <video className="file-video" controls preload="metadata" src={`${urls.video}#t=0.1`}>
      {urls.vtt && <track kind="subtitles" src={urls.vtt} srcLang={props.language} label={t("video.subtitles")} default />}
    </video>
  );
}

function OnlineItem({ item }: { item: Extract<VideoItem, { kind: "online" }> }) {
  const [error, setError] = useState<string | null>(null);
  const url = urlWithStart(item.url, item.start);
  return (
    <div className="online-card">
      <div className="online-title">{item.title ?? item.url}</div>
      <div className="muted small online-url">{item.url}</div>
      {item.start ? <div className="small">{t("video.startAt", { time: formatClock(item.start) })}</div> : null}
      <p className="muted small">{t("video.online")}</p>
      <button type="button" className="btn primary" onClick={() => openExternal(url).catch((e: unknown) => setError((e as Error).message))}>
        ↗ {t("video.openOnline")}
      </button>
      {error && <p className="warn">{error}</p>}
    </div>
  );
}
