// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板裡的影片區塊（SPEC §9.2）：編輯時的即時預覽與閱讀模式共用。
 *
 * - 本機影片：播放器只播這一段（從開始時間起播，到結束時間自動暫停）；有 setRange 時顯示「設為開始」「設為結束」。
 * - 線上影片：卡片（說明、網站、範圍），按 ↗ 用系統瀏覽器打開；不嵌入 App（YouTube 的內嵌播放器會出現錯誤 153）。
 */
import { t } from "../i18n";
import { onlineOpen, rangeText, type VideoRef } from "../figure/video";
import { formatClock, onlineRange, unplayableEmbed } from "../app/video";
import { openExternal } from "../platform/openExternal";

export interface VideoDeps {
  /** 本機影片的播放網址（相對於這一刷資料夾的路徑）；用完 release。讀不到回傳 null */
  media?(path: string): Promise<{ url: string; release(): void } | null>;
  /** 設定這一段的範圍（設為開始、設為結束、清除）；沒提供時不顯示這些按鈕（例如閱讀模式） */
  setRange?(start: number | undefined, end: number | undefined): void;
  /** 📷 截圖到白板：目前播放的位置（秒；SPEC §11.5）；沒提供時不顯示 */
  snapshot?(time: number): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

function button(text: string, title: string, run: () => void): HTMLButtonElement {
  const b = el("button", "btn small", text);
  b.type = "button";
  b.title = title;
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    run();
  });
  return b;
}

/** 閱讀模式：把 markdown 的影片佔位（.wb-video-slot）換成播放器；回傳的函式釋放全部 */
export function hydrateVideos(root: HTMLElement, deps: VideoDeps): () => void {
  const made: Array<() => void> = [];
  root.querySelectorAll<HTMLElement>(".wb-video-slot").forEach((slot) => {
    let ref: VideoRef;
    try {
      ref = JSON.parse(slot.dataset.video ?? "") as VideoRef;
    } catch {
      return;
    }
    const block = buildVideoBlock(ref, { media: deps.media });
    slot.replaceWith(block.el);
    made.push(block.destroy);
  });
  return () => made.splice(0).forEach((d) => d());
}

/** 建立影片區塊；destroy 時釋放播放網址 */
export function buildVideoBlock(ref: VideoRef, deps: VideoDeps): { el: HTMLElement; destroy(): void } {
  return ref.online ? onlineCard(ref) : localPlayer(ref, deps);
}

function localPlayer(ref: VideoRef, deps: VideoDeps): { el: HTMLElement; destroy(): void } {
  const wrap = el("div", "wb-video");
  const video = el("video");
  video.controls = true;
  video.preload = "metadata";
  video.playsInline = true;
  wrap.appendChild(video);
  const meta = el("div", "wb-video-meta");
  if (ref.caption) meta.appendChild(el("span", "wb-video-caption", ref.caption));
  const range = rangeText(ref.start, ref.end);
  meta.appendChild(el("span", "muted small", `🎬 ${ref.src}${range ? `｜${range}` : ""}`));
  wrap.appendChild(meta);
  video.addEventListener("error", () => {
    if (video.getAttribute("src")) meta.appendChild(el("div", "warn small", "這支影片在 App 裡播不出來（格式或編碼不支援，請轉成 H.264 的 MP4）"));
  });
  const start = ref.start ?? 0;
  // 只播這一段：從開始時間起播，到結束時間自動暫停；在範圍外按播放就從開始時間重播
  video.addEventListener("loadedmetadata", () => {
    if (start) video.currentTime = start;
  });
  video.addEventListener("play", () => {
    if ((ref.end && video.currentTime >= ref.end - 0.05) || video.currentTime < start - 0.5) video.currentTime = start;
  });
  video.addEventListener("timeupdate", () => {
    if (ref.end && video.currentTime >= ref.end) {
      video.pause();
      video.currentTime = ref.end;
    }
  });
  if (deps.setRange || deps.snapshot) {
    const bar = el("div", "wb-video-actions");
    const now = () => Math.round(video.currentTime * 10) / 10;
    if (deps.setRange) {
      bar.appendChild(
        button("⏮ 設為開始", "把目前播放的位置設為這一段的開始", () => {
          const s = now();
          deps.setRange!(s || undefined, ref.end && ref.end > s ? ref.end : undefined);
        }),
      );
      bar.appendChild(
        button("⏭ 設為結束", "把目前播放的位置設為這一段的結束", () => {
          const e = now();
          if (e > 0) deps.setRange!(ref.start && ref.start < e ? ref.start : undefined, e);
        }),
      );
      if (ref.start || ref.end) bar.appendChild(button("清除範圍", "整支影片都播", () => deps.setRange!(undefined, undefined)));
    }
    if (deps.snapshot) {
      // 截圖照目前畫面的時間（暫停在想要的畫面再按；播放中也可以）
      bar.appendChild(button("📷 截圖到白板", "把目前的畫面截下來（可以框選一塊）放在影片下面", () => deps.snapshot!(Math.round(video.currentTime * 100) / 100)));
    }
    wrap.appendChild(bar);
  }
  let release: (() => void) | null = null;
  let gone = false;
  if (deps.media) {
    void deps.media(ref.src).then(
      (m) => {
        if (!m) {
          meta.appendChild(el("div", "warn small", `找不到影片檔：${ref.src}`));
          return;
        }
        if (gone) return m.release();
        release = m.release;
        video.src = m.url;
      },
      (e: unknown) => meta.appendChild(el("div", "warn small", `影片讀不到：${(e as Error).message}`)),
    );
  }
  return {
    el: wrap,
    destroy() {
      gone = true;
      video.pause();
      video.removeAttribute("src");
      video.load();
      release?.();
    },
  };
}

function onlineCard(ref: VideoRef): { el: HTMLElement; destroy(): void } {
  const card = el("div", "online-card wb-online-video");
  card.appendChild(el("div", "online-title", `🎬 ${ref.caption || ref.src}`));
  let host = ref.src;
  try {
    host = new URL(ref.src).hostname.replace(/^www\./, "");
  } catch {
    /* 照原樣顯示 */
  }
  card.appendChild(el("div", "muted small online-url", host));
  const { url, start, end } = onlineOpen(ref);
  const can = onlineRange(ref.src);
  // 起點、結束照實說：網址帶不進去的，請使用者自己拖到起點、自己停下（和影片頁一樣）
  if (start && end && can.start && can.end) card.appendChild(el("div", "small online-range", t("video.range", { start: formatClock(start), end: formatClock(end) })));
  else {
    if (start) card.appendChild(el("div", "small online-range", t(can.start ? "video.startAt" : "video.startManual", { time: formatClock(start) })));
    if (end) card.appendChild(el("div", "small online-range", t(can.end ? "video.endAt" : "video.endManual", { time: formatClock(end) })));
  }
  if (unplayableEmbed(ref.src)) card.appendChild(el("p", "warn small online-embed", t("video.embedUnplayable")));
  const err = el("div", "warn small");
  card.appendChild(
    button(`↗ ${t("video.openOnline")}`, url, () => {
      openExternal(url).catch((e: unknown) => (err.textContent = (e as Error).message));
    }),
  );
  card.appendChild(err);
  return { el: card, destroy: () => undefined };
}
