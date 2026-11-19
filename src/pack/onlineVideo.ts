/**
 * 線上影片的起點與結束（video.json 的 online 項目，SPEC §5.5）：哪些網址能在打開時直接跳到 start、停在 end。
 * App 的影片頁和學習包檢查器共用這個判斷；skill 的 _common.py 的 online_start_style 是同一套規則。
 *
 *   網址       起點            結束
 *   youtube   ?t=90s          不行（一般的觀看網址不支援）
 *   vimeo     #t=1m30s        &end=3m10s（Vimeo 的片段分享寫法；# 後面原有的其他參數保留）
 *   bilibili  ?t=90           不行
 *   media     #t=90           #t=90,120（直接的影音檔：媒體片段；網址原本有 # 就都不能加）
 *
 * YouTube 內嵌網址（/embed/<ID>、/embed?listType=…，含 youtube-nocookie.com）不能直接打開：內嵌播放器要求 Referer
 * （YouTube API 服務條款），App 從系統瀏覽器或 noreferrer 的新分頁打開時沒有，播放器會出現錯誤 153。
 * 能轉的一律改用一般網址打開（見 playableUrl），所以起點、結束和一般觀看網址相同；轉不了的照樣打開，但畫面提示、檢查器警告。
 *
 * 其他網站沒有通用的寫法：使用者打開後要自己拖到起點、自己停下。
 */
export type StartStyle = "youtube" | "vimeo" | "bilibili" | "media";

/** 學習包檢查器的警告：online 項目設了 start，但這個網站沒辦法帶入（和 validate_pack.py 同一句） */
export const START_MANUAL_WARNING =
  "這個網站沒辦法在打開時自動跳到 start 的時間（只支援 YouTube 單支影片、Vimeo、Bilibili 與直接的影音檔網址），使用者要自己拖到起點";

/** 學習包檢查器的警告：online 項目設了 end，但這個網站沒辦法停在那裡（和 validate_pack.py 同一句） */
export const END_MANUAL_WARNING = "這個網站沒辦法在打開時自動停在 end 的時間（只支援 Vimeo 與直接的影音檔網址），使用者要自己停下";

/** 學習包檢查器的警告：YouTube 內嵌網址裡的 end 轉成觀看網址時帶不進去（和 validate_pack.py 同一句） */
export const EMBED_END_WARNING =
  "YouTube 內嵌網址裡的 end 帶不進去（App 改用一般觀看網址打開），使用者要自己停下：建議改用觀看網址，並在 video.json 寫 end";

/** 學習包檢查器的警告：轉不成一般網址的 YouTube 內嵌網址（和 validate_pack.py 同一句） */
export const UNPLAYABLE_EMBED_WARNING =
  "這個 YouTube 內嵌網址沒辦法改成一般網址，直接打開會出現播放錯誤 153：請改用影片（watch?v=）或播放清單（playlist?list=）的網址";

/** 學習包檢查器的警告：YouTube 內嵌網址裡的 start 帶不進去（打開的是播放清單頁；和 validate_pack.py 同一句） */
export const EMBED_START_WARNING = "YouTube 內嵌網址裡的 start 帶不進去（App 改開播放清單頁），使用者要自己拖到起點";

/** 學習包檢查器的警告：YouTube 內嵌網址的 playlist 參數列了接著播放的影片（和 validate_pack.py 同一句） */
export const EMBED_PLAYLIST_WARNING =
  "YouTube 內嵌網址的 playlist 列了接著播放的影片：App 只打開第一支，其他的另列連結；建議改用播放清單（playlist?list=）的網址";

/** 直接的影音檔副檔名（瀏覽器自己播放，認得媒體片段 #t=） */
const MEDIA_EXT_RE = /\.(mp4|m4v|webm|ogv|ogg|mov|mp3|m4a|wav|oga|opus|flac)$/i;

function parseHttp(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

function isYouTubeHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "youtu.be" || ["youtube.com", "youtube-nocookie.com"].some((d) => h === d || h.endsWith(`.${d}`));
}

/** YouTube 內嵌網址：/embed/<ID>、/embed/videoseries，或不帶斜線的 /embed?listType=…&list=… */
function youtubeEmbed(url: string): URL | null {
  const u = parseHttp(url);
  if (!u || !isYouTubeHost(u.hostname)) return null;
  return u.pathname === "/embed" || u.pathname.startsWith("/embed/") ? u : null;
}

/** YouTube 影片 ID：11 碼，英數、_、-（官方文件與實際網址都是這個格式；截短的 ID 打不開） */
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** 學習包檢查器的警告：YouTube 網址裡的影片 ID 不是 11 碼（後面接那些 ID；和 validate_pack.py 同一句） */
export const BAD_VIDEO_ID_WARNING = "YouTube 網址裡的影片 ID 不是 11 碼（網址可能不完整），請確認：";

/**
 * 內嵌網址要打開的影片：路徑上的影片（/embed/<ID>），以及 playlist 參數列的影片（逗號分隔，接著播放）。
 * 不是 11 碼的 ID 不用（記在 invalid）：路徑上的 ID 不合格時，有播放清單就開播放清單頁，不然用 playlist 參數第一個合格的。
 * 路徑沒有影片、也沒有播放清單（list）時，第一支用 playlist 參數的第一個。
 * following 不含第一支、不重複：loop=1&playlist=<同一支>（官方讓單支影片重複播放的寫法）不算接著播放。
 */
function embedVideos(u: URL): { main: string | null; list: string | null; following: string[]; invalid: string[] } {
  const raw = u.pathname.startsWith("/embed/") ? (u.pathname.slice("/embed/".length).split("/")[0] ?? "") : "";
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    /* 編碼不完整就用原字串 */
  }
  const listType = u.searchParams.get("listType");
  const listParam = u.searchParams.get("list");
  const list = listParam && (listType === null || listType === "playlist") ? listParam : null;
  const listed = (u.searchParams.get("playlist") ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const queued = listed.filter((v) => VIDEO_ID_RE.test(v));
  const hasPathVideo = !!id && id !== "videoseries";
  const pathVideo = hasPathVideo && VIDEO_ID_RE.test(id) ? id : null;
  const invalid = [...new Set([...(hasPathVideo && !pathVideo ? [id] : []), ...listed.filter((v) => !VIDEO_ID_RE.test(v))])];
  // 路徑上有（合格的）影片就從它開始；沒有時，有播放清單就開播放清單頁，不然從 playlist 參數第一個合格的開始
  const main = pathVideo ?? (!list && queued.length ? queued[0] : null);
  const following = [...new Set(queued)].filter((v) => v !== main);
  return { main, list, following, invalid };
}

/** 檢查器列出影片 ID 時，空白的 ID 寫成這樣（watch?v=、youtu.be/ 後面沒有 ID） */
export const EMPTY_VIDEO_ID = "（空白）";

/**
 * 單支影片的 YouTube 一般網址（watch?v=、youtu.be/、直播回放 /live/、短片 /shorts/）上寫的影片 ID（空白就是 ""）；不是這幾種網址回傳 null。
 */
function watchVideoId(u: URL): string | null {
  const segment = (raw: string) => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw; // 編碼不完整就用原字串
    }
  };
  if (u.hostname.toLowerCase() === "youtu.be") return segment(u.pathname.slice(1).split("/")[0] ?? "");
  if (u.pathname === "/watch") return u.searchParams.get("v") ?? ""; // 查詢參數已經解碼過
  // 直播回放 /live/<ID>、短片 /shorts/<ID>：加 t 和觀看網址一樣會跳到起點（瀏覽器實測）。
  // 後面沒有 ID 的 /live、/shorts 是 YouTube 的直播、短片入口頁（正常網頁，不是貼漏的網址）：不算單支影片，也不算 ID 空白
  for (const prefix of ["/live", "/shorts"]) {
    if (u.pathname === prefix || u.pathname.startsWith(`${prefix}/`)) return segment(u.pathname.slice(prefix.length + 1).split("/")[0] ?? "") || null;
  }
  return null;
}

/**
 * YouTube 網址裡不合格（不是 11 碼，或是空白）的影片 ID：內嵌網址的路徑與 playlist 參數、一般觀看網址的 v、youtu.be 短網址。
 * 內嵌網址的不合格 ID App 會略過；一般網址沒辦法修正，只能請作者確認網址是否完整。空白的 ID 寫成 EMPTY_VIDEO_ID。
 */
export function badVideoIds(url: string): string[] {
  const embed = youtubeEmbed(url);
  if (embed) return embedVideos(embed).invalid;
  const u = parseHttp(url);
  if (!u || !isYouTubeHost(u.hostname)) return [];
  const id = watchVideoId(u);
  if (id === null || VIDEO_ID_RE.test(id)) return [];
  return [id || EMPTY_VIDEO_ID];
}

/**
 * 實際交給瀏覽器打開的網址：YouTube 內嵌網址轉成一般網址（其他網址原樣）。
 *   /embed/<ID>?start=30&list=…                    → https://www.youtube.com/watch?v=<ID>&list=…&t=30s（網址自己的起點轉成 t；end 帶不進去）
 *   /embed?playlist=<ID1>,<ID2>                     → https://www.youtube.com/watch?v=<ID1>（其餘見 followingVideos）
 *   /embed/videoseries?list=…、/embed?listType=playlist&list=…（沒寫 listType 也算）→ https://www.youtube.com/playlist?list=…
 *   其他（listType=user_uploads、沒有影片也沒有播放清單）：轉不了，原樣（見 unplayableEmbed）
 */
export function playableUrl(url: string): string {
  const u = youtubeEmbed(url);
  if (!u) return url;
  const { main, list } = embedVideos(u);
  if (main) {
    const out = new URL("https://www.youtube.com/watch");
    out.searchParams.set("v", main);
    if (list) out.searchParams.set("list", list);
    const start = u.searchParams.get("start");
    if (start && /^\d+$/.test(start) && Number(start) > 0) out.searchParams.set("t", `${Number(start)}s`);
    return out.toString();
  }
  if (list) {
    const pl = new URL("https://www.youtube.com/playlist");
    pl.searchParams.set("list", list);
    return pl.toString();
  }
  return url;
}

/** 內嵌網址的 playlist 參數列的、接著播放的其他影片（觀看網址）；App 只打開第一支，這些另列連結 */
export function followingVideos(url: string): string[] {
  const u = youtubeEmbed(url);
  if (!u) return [];
  return embedVideos(u).following.map((id) => {
    const w = new URL("https://www.youtube.com/watch");
    w.searchParams.set("v", id);
    return w.toString();
  });
}

/** 轉不成一般網址的 YouTube 內嵌網址（直接打開會出現播放錯誤 153） */
export function unplayableEmbed(url: string): boolean {
  return youtubeEmbed(url) !== null && playableUrl(url) === url;
}

/** YouTube 內嵌網址自己帶的起點、結束（start、end 參數，整數秒）；不是內嵌網址回傳空物件 */
export function embeddedRange(url: string): { start?: number; end?: number } {
  const u = youtubeEmbed(url);
  if (!u) return {};
  const sec = (k: string) => {
    const v = u.searchParams.get(k);
    return v !== null && /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : undefined;
  };
  return { start: sec("start"), end: sec("end") };
}

/**
 * 這個線上影片實際要看的範圍：學習包的 start、end 為準；學習包沒填的部分用 YouTube 內嵌網址自己帶的範圍
 * （轉成觀看網址時 start 變成 t、end 帶不進去，畫面仍要照實說「看到幾分幾秒為止」）。合併規則和 urlWithRange 相同：
 * 學習包有 end 時整段用學習包的；只有 start 時，原網址的 end 晚於新起點才算。
 */
export function effectiveRange(url: string, start?: number, end?: number): { start: number; end: number } {
  const from = start && start > 0 ? start : 0;
  const to = end && end > from ? end : 0;
  if (to) return { start: from, end: to };
  const own = embeddedRange(url);
  const s = from || own.start || 0;
  return { start: s, end: own.end && own.end > s ? own.end : 0 };
}

/** 這個網址（打開時的樣子，見 playableUrl）能不能帶入起點，用哪一種寫法 */
export function onlineStartStyle(url: string): StartStyle | null {
  const u = parseHttp(playableUrl(url));
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  const under = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (isYouTubeHost(host)) {
    // 只有單支影片的網址（合格的 watch?v=<11 碼>、youtu.be/<11 碼>、/live/<11 碼>、/shorts/<11 碼>，或轉得成觀看網址的內嵌網址）
    // 能帶起點；頻道、首頁、播放清單頁、ID 空白或不合格的網址，加了 t 也不會跳到起點
    const id = watchVideoId(u);
    return id !== null && VIDEO_ID_RE.test(id) ? "youtube" : null;
  }
  if (under("vimeo.com")) return "vimeo";
  if (under("bilibili.com")) return "bilibili";
  if (MEDIA_EXT_RE.test(u.pathname) && !u.hash) return "media";
  return null;
}

/** 這種網址能不能停在 end（Vimeo、直接的影音檔） */
export function canStopAtEnd(style: StartStyle | null): boolean {
  return style === "vimeo" || style === "media";
}

/** Vimeo 的時間寫法（官方說明的格式：1m30s；一小時以上 1h2m3s） */
function vimeoTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  return `${h ? `${h}h` : ""}${Math.floor((s % 3600) / 60)}m${s % 60}s`;
}

/** 讀 Vimeo 網址裡的時間（1m30s、90s、90、1h2m3s）；看不懂回傳 null */
function parseVimeoTime(text: string): number | null {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s?)?$/.exec(text.trim());
  if (!m || !text.trim()) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/**
 * 交給瀏覽器打開的網址：先換成能直接打開的網址（playableUrl），再帶上起點與結束（能帶的才帶，規則見檔案開頭）。
 * - 學習包有 end：學習包的範圍整段取代網址原有的片段，起點沒填或是 0 就是從頭開始
 *   （拿掉網址原有的起點；只有 end 時，直接的影音檔寫成 #t=0,90）
 * - 只有 start：只換起點；Vimeo 網址原有、晚於新起點的 end 保留
 * - 兩個都沒填（或 start 是 0、沒有 end）：網址原樣使用（包括網址自己的片段）
 * 網址原本的其他參數都保留。
 */
export function urlWithRange(url: string, start?: number, end?: number): string {
  const playable = playableUrl(url);
  const from = start && start > 0 ? start : 0;
  const to = end && end > from ? end : 0;
  if (!from && !to) return playable;
  const style = onlineStartStyle(playable);
  if (!style) return playable;
  const u = new URL(playable);
  if (style === "youtube" || style === "bilibili") {
    if (from) u.searchParams.set("t", style === "youtube" ? `${Math.floor(from)}s` : String(Math.floor(from)));
    else if (u.searchParams.has("t")) u.searchParams.delete("t"); // 只有 end：從頭開始（結束時間這兩個網站帶不進去，使用者自己停）
  } else if (style === "media") {
    u.hash = to ? `t=${from},${to}` : `t=${from}`;
  } else {
    // Vimeo：只改 t、end，# 後面原有的其他參數（例如 share=copy）照留；時間一律 t 和 end 一起寫（官方的片段寫法）
    const params = new URLSearchParams(u.hash.slice(1));
    const t = vimeoTime(from);
    let stop = params.get("end");
    if (to) stop = vimeoTime(to);
    else {
      // 只有 start：網址原有的 end 晚於新起點才保留（不然是空的片段）
      const endSec = stop === null ? null : parseVimeoTime(stop);
      if (endSec !== null && endSec <= from) stop = null;
    }
    const rest = [...params].filter(([k]) => k !== "t" && k !== "end");
    const out = new URLSearchParams();
    out.set("t", t);
    if (stop !== null) out.set("end", stop);
    for (const [k, v] of rest) out.append(k, v);
    u.hash = out.toString();
  }
  return u.toString();
}
