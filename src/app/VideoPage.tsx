// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/** 教學影片頁：依 video.json 顯示旁白投影片、影片檔或線上影片（多個時可切換，第一個是預設）。 */
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { resolveInside } from "../pack/markdown";
import { openExternal } from "../platform/openExternal";
import { packPath } from "../projects/projects";
import { mediaUrls, type FileStore } from "../storage/fs";
import SlidesPlayer from "./SlidesPlayer";
import {
  effectiveRange,
  followingVideos,
  formatClock,
  loadSlidesDeck,
  loadVideoItems,
  onlineRange,
  unplayableEmbed,
  urlWithRange,
  type SlidesDeck,
  type VideoItem,
} from "./video";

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
      {/* 每個頁籤各自建立元件（key）：切走後舊頁籤晚到的讀取結果、錯誤訊息都不會帶到新頁籤 */}
      {item.kind === "slides" && <SlidesItem key={active} {...props} item={item} />}
      {item.kind === "file" && <FileItem key={active} {...props} item={item} />}
      {item.kind === "online" && <OnlineItem key={active} item={item} />}
    </div>
  );
}

function SlidesItem(props: { store: FileStore; projectId: string; lectureDir: string; language: string; item: Extract<VideoItem, { kind: "slides" }> }) {
  const [deck, setDeck] = useState<SlidesDeck | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setDeck(null);
    setError(null);
    loadSlidesDeck(props.store, props.projectId, props.lectureDir, props.item)
      .then((d) => !cancelled && setDeck(d))
      .catch((e: unknown) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, [props.store, props.projectId, props.lectureDir, props.item]);
  if (error) return <p className="warn">{t("video.error", { message: error })}</p>;
  if (!deck) return <p className="muted">{t("video.loading")}</p>;
  return <SlidesPlayer store={props.store} projectId={props.projectId} deck={deck} language={props.language} />;
}

function FileItem(props: { store: FileStore; projectId: string; lectureDir: string; language: string; item: Extract<VideoItem, { kind: "file" }> }) {
  const [urls, setUrls] = useState<{ video: string; vtt?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // 切走時全部釋放：還在讀的那一個讀完立刻釋放，字幕不再讀
    const made = mediaUrls(props.store);
    (async () => {
      const vdir = `${props.lectureDir}/video`;
      const vpath = resolveInside(vdir, props.item.path);
      if (!vpath) throw new Error("影片路徑不合法");
      const type = vpath.endsWith(".webm") ? "video/webm" : "video/mp4";
      // 桌面版：asset 協定從磁碟串流，大型影片不讀進記憶體
      const video = await made.media(packPath(props.projectId, vpath), type);
      if (video === null) return;
      let vtt: string | undefined;
      const spath = props.item.subtitles ? resolveInside(vdir, props.item.subtitles) : null;
      if (spath) {
        // 字幕檔很小，用 Blob 網址（避免 asset 協定的 MIME 類型問題）
        const url = await made.blob(packPath(props.projectId, spath), "text/vtt");
        if (url === null) return;
        vtt = url;
      }
      setUrls({ video, vtt });
    })().catch((e: unknown) => !made.closed && setError((e as Error).message));
    return () => made.close();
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
  const url = urlWithRange(item.url, item.start, item.end);
  const can = onlineRange(item.url);
  // 實際要看的範圍：學習包沒填的部分用 YouTube 內嵌網址自己帶的（例如原網址的 end 帶不進去，仍要請使用者自己停下）
  const { start, end } = effectiveRange(item.url, item.start, item.end);
  // YouTube 內嵌網址的 playlist 參數列的其他影片：App 只打開第一支，其他的另列連結
  const following = followingVideos(item.url);
  const open = (target: string) => openExternal(target).catch((e: unknown) => setError((e as Error).message));
  return (
    <div className="online-card">
      <div className="online-title">{item.title ?? item.url}</div>
      <div className="muted small online-url">{item.url}</div>
      {/* 起點、結束照實說：網址帶不進去的，請使用者自己拖到起點、自己停下 */}
      {start && end && can.start && can.end ? (
        <div className="small online-range">{t("video.range", { start: formatClock(start), end: formatClock(end) })}</div>
      ) : (
        <>
          {start ? <div className="small online-range">{t(can.start ? "video.startAt" : "video.startManual", { time: formatClock(start) })}</div> : null}
          {end ? <div className="small online-range">{t(can.end ? "video.endAt" : "video.endManual", { time: formatClock(end) })}</div> : null}
        </>
      )}
      {unplayableEmbed(item.url) && <p className="warn small online-embed">{t("video.embedUnplayable")}</p>}
      <p className="muted small">{t("video.online")}</p>
      <button type="button" className="btn primary" onClick={() => void open(url)}>
        ↗ {t("video.openOnline")}
      </button>
      {following.length > 0 && (
        <div className="small online-following">
          {t("video.following")}
          {following.map((target, i) => (
            <button key={target} type="button" className="btn small" onClick={() => void open(target)}>
              {t("video.followingItem", { n: i + 2 })} ↗
            </button>
          ))}
        </div>
      )}
      {error && <p className="warn">{error}</p>}
    </div>
  );
}
