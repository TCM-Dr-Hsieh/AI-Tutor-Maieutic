// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板上的動畫圖（SPEC §11.3）：<img> 裡的 SMIL 動畫會自己播，但不能暫停、重播，所以編輯畫面改成內嵌 SVG。
 *
 * 內嵌之前先清理（圖檔可能被改過）：拿掉 script、foreignObject、事件屬性（on…）、指到外面的連結；
 * id 加上每張圖不同的前綴（同一頁有好幾張圖時 clipPath 等不會互相干擾）。
 */
import { renameTimingIds } from "./smil";
import { stripFigureMeta } from "./svgFile";
import { svgIntrinsicSize } from "./svgSize";
import { fragmentId, hasLooseUrl, hasNonLocalUrl, imageFunction, localRefId, renameUrlRefs, trimUrl, XLINK_NS } from "./svgTokens";

const SVG_NS = "http://www.w3.org/2000/svg";
/** 不能內嵌的元素（會執行程式、載入外部內容，或不需要）。<use> 另外看：連結是同一張圖裡的 #id 才留著（SPEC §11.7） */
const DROP = new Set(["script", "foreignobject", "iframe", "object", "embed", "a", "style", "metadata", "handler", "listener", "audio", "video"]);
const ANIMATIONS = new Set(["animate", "set", "animatetransform", "animatemotion"]);
/** 圖檔裡允許的連結：同一張圖裡的 #id，或嵌在檔案裡的點陣圖 */
const SAFE_HREF = /^(#|data:image\/(png|jpe?g|gif|webp);)/i;

let seq = 0;

/** 動畫圖檔 → 可以內嵌的 <svg>（不是合法的 SVG 回傳 null） */
export function inlineAnimation(svgText: string): SVGSVGElement | null {
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(stripFigureMeta(svgText), "image/svg+xml");
  } catch {
    return null;
  }
  const root = doc.documentElement;
  if (!root || root.localName !== "svg" || root.namespaceURI !== SVG_NS || doc.getElementsByTagName("parsererror").length) return null;
  sanitize(root);
  // 前綴不能有 -、.、+：Chromium 把 begin="a-b.end" 讀成 a 減去「b.end」（第 31 輪審查：原本是 wbanim1-，改名後接著播的找不到）
  prefixIds(root, `wbanim${++seq}_`);
  const svg = document.importNode(root, true) as unknown as SVGSVGElement;
  svg.classList.add("cm-anim-svg");
  // 和 <img> 一樣：照原本的大小，只限制不超過欄寬（依比例）
  const { width: w, height: h } = svgIntrinsicSize({ width: svg.getAttribute("width"), height: svg.getAttribute("height"), viewBox: svg.getAttribute("viewBox") }, { width: 480, height: 360 });
  svg.style.width = `min(100%, ${Math.round(w)}px)`;
  svg.style.height = "auto";
  svg.style.aspectRatio = `${w} / ${h}`;
  svg.setAttribute("role", "img");
  return svg;
}

function sanitize(root: Element): void {
  const all = [root, ...Array.from(root.getElementsByTagName("*"))];
  for (const el of all) {
    if (!el.isConnected && el !== root) continue;
    const name = el.localName.toLowerCase();
    if (DROP.has(name) || el.namespaceURI !== SVG_NS) {
      el.remove();
      continue;
    }
    // 生效的連結：沒有前綴的 href 優先（空的也是），再來是 xlink 命名空間的（和四格的 linkOf 一樣）
    const links = Array.from(el.attributes).filter((a) => a.localName === "href" && (a.namespaceURI === null || a.namespaceURI === XLINK_NS));
    const link = links.find((a) => a.namespaceURI === null) ?? links[0];
    const unsafe = (a: Attr) => !SAFE_HREF.test(trimUrl(a.value));
    if (ANIMATIONS.has(name)) {
      // 動畫不能改連結、事件
      const target = (el.getAttribute("attributeName") ?? "").toLowerCase();
      // 動畫的目標：空的連結是所在的元素；指到外面、只有空白的沒有作用（Chrome 也是），整個拿掉，
      // 不能只拿掉連結（第 32 輪審查：拿掉後目標變成所在的元素，或變成另一個連結指的元素）
      if (target.includes("href") || target.startsWith("on") || target === "style" || (link && link.value !== "" && unsafe(link))) {
        el.remove();
        continue;
      }
    } else if (link && unsafe(link)) {
      // 生效的連結不安全：連結都拿掉（只拿掉這一個的話，另一個連結會變成生效的；第 32 輪審查）
      for (const a of links) el.removeAttributeNode(a);
    }
    for (const a of Array.from(el.attributes)) {
      const n = a.name.toLowerCase();
      const v = a.value.trim();
      if (n.startsWith("on")) el.removeAttribute(a.name);
      // href 不管前綴（xlink:href、xl:href……）都要檢查（第 30 輪：原本只看名稱，xl:href 的外部網址沒擋到）；
      // 網址照瀏覽器的規則整理再看（trimUrl，和找引用一樣）。動畫空的連結留著（目標是所在的元素）
      else if (a.localName.toLowerCase() === "href" && unsafe(a) && !(a === link && a.value === "")) el.removeAttribute(a.name);
      // 指到本機以外的 url()、javascript:、有跳脫字元的函式（CSS 的 u\72 l( 也是 url(）：拿掉
      // 沒有右括號的 url(、任何反斜線（CSS 的跳脫字元：url(#\70 g) 是 url(#pg)）也拿掉：改名對不到，內嵌在頁面裡時
      // 會用到 App 頁面上同名的漸層（SPEC §11.7 第五輪複查；原本只擋「反斜線後面還有 (」）
      // 不用 url() 也能載入外面圖片的 image-set("網址" 1x) 這類（第六輪複查 P2：原本會向外連網）
      else if (hasNonLocalUrl(v) || hasLooseUrl(v) || imageFunction(v) !== undefined || /javascript:/i.test(v) || v.includes("\\")) el.removeAttribute(a.name);
    }
  }
  // <use>：生效的連結指到這張圖裡、拿掉不能內嵌的元素之後還在的 id 才留著（不會載入外面的東西；SVG 片段用得到，SPEC §11.7）。
  // 第一輪複查：原本只看是不是 # 開頭，指到 App 頁面上別的 SVG 的也留著；第二輪：id 原本在拿掉元素之前收集，
  // <a id="x">、<foreignObject> 裡的 id 也算，<use href="#x"> 沒有被改名，又指到頁面上的
  // 第三輪：拿掉的 <use> 自己的 id、裡面的 id 也不算（一層接一層），所以重複做到沒有再拿掉為止
  for (let removed = true; removed; ) {
    removed = false;
    const live = [root, ...Array.from(root.getElementsByTagName("*"))];
    const ownIds = new Set(live.map((e) => e.getAttribute("id")).filter((id): id is string => !!id));
    for (const el of live) {
      if (el.localName !== "use") continue;
      const links = Array.from(el.attributes).filter((a) => a.localName === "href" && (a.namespaceURI === null || a.namespaceURI === XLINK_NS));
      const link = links.find((a) => a.namespaceURI === null) ?? links[0];
      const ref = link ? localRefId(link.value) : undefined;
      if (!(ref !== undefined && ownIds.has(ref))) {
        el.remove();
        removed = true;
      }
    }
  }
}

function prefixIds(root: Element, prefix: string): void {
  const all = [root, ...Array.from(root.getElementsByTagName("*"))];
  const ids = new Map<string, string>();
  for (const el of all) {
    const id = el.getAttribute("id");
    if (id) {
      ids.set(id, prefix + id);
      el.setAttribute("id", prefix + id);
    }
  }
  // 指到這張圖以外的 id（內嵌在頁面裡時會照 App 頁面找：<feImage> 畫進頁面上別的 SVG、動畫改頁面上的元素）：
  // 改成一定不存在的 id，和單獨打開圖檔時找不到目標一樣（SPEC §11.7）。圖裡沒有 id 時也要做
  const used = new Set(ids.values());
  let missing = `${prefix}missing`;
  while (used.has(missing)) missing += "_";
  for (const el of all) {
    const animation = ANIMATIONS.has(el.localName.toLowerCase());
    for (const a of Array.from(el.attributes)) {
      if (a.name === "id") continue;
      let v = a.value;
      // 連結：沒有前綴的 href，或 xlink 命名空間的（任何前綴）；和四格一樣照 localRefId 找
      // （片段解開 %XX：第 30 輪審查；網址前後的空白照 URL 的規則拿掉：第 31 輪）
      const isHref = a.localName === "href" && (a.namespaceURI === null || a.namespaceURI === XLINK_NS);
      const ref = isHref ? localRefId(v) : undefined;
      if (ref !== undefined) v = `#${ids.get(ref) ?? missing}`;
      v = renameUrlRefs(v, (id) => ids.get(fragmentId(id)) ?? missing); // 和四格共用的寫法（url( #a )、url('#a')、URL(#a)：第 27 輪審查）
      // 動畫的 begin、end 裡引用的 id（grow.end、btn.click：第 31 輪審查）
      if (animation && (a.name === "begin" || a.name === "end")) v = renameTimingIds(v, (id) => ids.get(id) ?? missing);
      if (v !== a.value) el.setAttribute(a.name, v);
    }
  }
}

/** 有旁白的動畫（SPEC §11.6）：控制列多一個「🔊 有旁白播放」、圖下面一行字幕、還沒配音時的「🔄 配音」 */
export interface NarrationControl {
  /** 幾句還沒配音（朗讀 API 存不到聲音的；播放時用系統語音） */
  pending: number;
  /** 實際查一次：還沒配音的，加上聲音檔不見了的（被清掉、復原回舊圖；第二次複查） */
  checkPending?(): Promise<number>;
  /** 從頭播一次（要在按下去的當下呼叫）；ended 的 held：動畫停著（自然播完停在最後一格，或暫停中被停掉停在原處） */
  play(svg: SVGSVGElement, ui: { caption(text: string): void; ended(message?: string, held?: boolean): void }): { stop(): void; pause(): void; resume(): void };
  /** 補上還沒配音的句子；回傳說明（null＝都補上了） */
  redub?(): Promise<string | null>;
}

/**
 * ⏸ 暫停／▶ 播放、⟲ 重播。裡面的 <svg>（公式）也一起控制：Chrome 裡每個 <svg> 有自己的時鐘，
 * 外層的暫停、重播管不到（實測；第 32 輪：移動的公式標籤按了暫停還在動、重播時沒有回到開頭）。
 * 有旁白時（SPEC §11.6）：「🔊 有旁白播放」從頭播一次；播的時候暫停、繼續一起控制聲音，重播改成不出聲重播
 */
export function animationControls(svg: SVGSVGElement, narration?: NarrationControl | null): HTMLElement {
  const clocks = () => [svg, ...Array.from(svg.querySelectorAll("svg"))];
  const wrap = document.createElement("div");
  const bar = document.createElement("div");
  bar.className = "cm-anim-controls";
  wrap.appendChild(bar);
  let voice: { stop(): void; pause(): void; resume(): void } | null = null;
  const button = (title: string, run: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.title = title;
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      run();
    });
    bar.appendChild(b);
    return b;
  };
  let paused = false;
  const show = () => {
    toggle.textContent = paused ? "▶ 播放" : "⏸ 暫停";
    toggle.title = paused ? "繼續播放動畫" : "暫停動畫";
    toggle.setAttribute("aria-pressed", String(paused));
  };
  const toggle = button("暫停動畫", () => {
    if (voice) {
      if (paused) voice.resume();
      else voice.pause();
    } else
      for (const s of clocks()) {
        if (paused) s.unpauseAnimations();
        else s.pauseAnimations();
      }
    paused = !paused;
    show();
  });
  const replay = button("從頭播放", () => {
    voice?.stop();
    for (const s of clocks()) {
      s.setCurrentTime(0);
      s.unpauseAnimations();
    }
    paused = false;
    show();
  });
  replay.textContent = "⟲ 重播";
  show();
  if (!narration) return wrap;

  // ---- 旁白（SPEC §11.6）----
  const caption = document.createElement("div");
  caption.className = "cm-anim-caption";
  caption.setAttribute("aria-live", "polite");
  const note = document.createElement("div");
  note.className = "cm-anim-note";
  const speak = button("有旁白、從頭播一次", () => {
    if (voice) return voice.stop();
    paused = false;
    show();
    note.textContent = "";
    voice = narration.play(svg, {
      caption: (text) => {
        caption.textContent = text;
      },
      ended: (message, held) => {
        voice = null;
        caption.textContent = "";
        // 自然播完（停在最後一格）、暫停中被停掉（停在原處）：按鈕是「▶ 播放」（按一次就繼續；第二次複查 P3：原本顯示暫停，要按兩次）
        paused = !!held;
        speak.textContent = "🔊 有旁白播放";
        show();
        if (message) note.textContent = message;
      },
    });
    speak.textContent = "⏹ 停止旁白";
  });
  speak.textContent = "🔊 有旁白播放";
  bar.insertBefore(speak, bar.firstChild);
  wrap.appendChild(caption);
  let redub: HTMLButtonElement | null = null;
  /** 按過「🔄 配音」就換一代：之前開始的缺檔檢查晚回來時不採用（第三次複查 P3：原本把「已經配好音了」改回還沒配音） */
  let generation = 0;
  /** 顯示還沒配音的句數與「🔄 配音」 */
  const showPending = (n: number) => {
    if (n <= 0) return;
    note.textContent = `還沒配音 ${n} 句（先用系統語音唸）`;
    if (!narration.redub || redub) return;
    const b = (redub = button("補上還沒配音的句子", async () => {
      generation++;
      b.disabled = true;
      b.textContent = "配音中…";
      const msg = await narration.redub!().catch((e: unknown) => (e as Error).message);
      if (msg) {
        note.textContent = msg;
        b.disabled = false;
        b.textContent = "🔄 配音";
      } else {
        note.textContent = "已經配好音了。";
        b.remove();
        redub = null;
      }
    }));
    b.textContent = "🔄 配音";
  };
  showPending(narration.pending);
  // 聲音檔不見了的句子也算還沒配音（實際查過才知道）
  const asked = generation;
  void narration.checkPending?.().then((n) => generation === asked && n > narration.pending && showPending(n), () => undefined);
  wrap.appendChild(note);
  return wrap;
}
