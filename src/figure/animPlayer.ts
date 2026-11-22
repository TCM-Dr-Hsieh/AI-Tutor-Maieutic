/**
 * 白板上的動畫圖（SPEC §11.3）：<img> 裡的 SMIL 動畫會自己播，但不能暫停、重播，所以編輯畫面改成內嵌 SVG。
 *
 * 內嵌之前先清理（圖檔可能被改過）：拿掉 script、foreignObject、事件屬性（on…）、指到外面的連結；
 * id 加上每張圖不同的前綴（同一頁有好幾張圖時 clipPath 等不會互相干擾）。
 */
import { renameTimingIds } from "./smil";
import { stripFigureMeta } from "./svgFile";
import { svgIntrinsicSize } from "./svgSize";
import { fragmentId, hasNonLocalUrl, localRefId, renameUrlRefs, trimUrl, XLINK_NS } from "./svgTokens";

const SVG_NS = "http://www.w3.org/2000/svg";
/** 不能內嵌的元素（會執行程式、載入外部內容，或不需要） */
const DROP = new Set(["script", "foreignobject", "iframe", "object", "embed", "a", "style", "metadata", "handler", "listener", "audio", "video", "use"]);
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
  // 和 <img> 一樣：不超過原本大小、欄寬、640px，高度不超過 460px（依比例）
  const { width: w, height: h } = svgIntrinsicSize({ width: svg.getAttribute("width"), height: svg.getAttribute("height"), viewBox: svg.getAttribute("viewBox") }, { width: 480, height: 360 });
  const max = Math.min(w, 640, (460 * w) / h);
  svg.style.width = `min(100%, ${Math.round(max)}px)`;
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
      else if (hasNonLocalUrl(v) || /javascript:/i.test(v) || /\\[\s\S]*\(/.test(v)) el.removeAttribute(a.name);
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
  if (!ids.size) return;
  for (const el of all) {
    const animation = ANIMATIONS.has(el.localName.toLowerCase());
    for (const a of Array.from(el.attributes)) {
      if (a.name === "id") continue;
      let v = a.value;
      // 連結：沒有前綴的 href，或 xlink 命名空間的（任何前綴）；和四格一樣照 localRefId 找
      // （片段解開 %XX：第 30 輪審查；網址前後的空白照 URL 的規則拿掉：第 31 輪）
      const isHref = a.localName === "href" && (a.namespaceURI === null || a.namespaceURI === XLINK_NS);
      const ref = isHref ? localRefId(v) : undefined;
      const target = ref === undefined ? undefined : ids.get(ref);
      if (target) v = `#${target}`;
      v = renameUrlRefs(v, (id) => ids.get(fragmentId(id))); // 和四格共用的寫法（url( #a )、url('#a')、URL(#a)：第 27 輪審查）
      // 動畫的 begin、end 裡引用的 id（grow.end、btn.click：第 31 輪審查）
      if (animation && (a.name === "begin" || a.name === "end")) v = renameTimingIds(v, (id) => ids.get(id));
      if (v !== a.value) el.setAttribute(a.name, v);
    }
  }
}

/**
 * ⏸ 暫停／▶ 播放、⟲ 重播。裡面的 <svg>（公式）也一起控制：Chrome 裡每個 <svg> 有自己的時鐘，
 * 外層的暫停、重播管不到（實測；第 32 輪：移動的公式標籤按了暫停還在動、重播時沒有回到開頭）
 */
export function animationControls(svg: SVGSVGElement): HTMLElement {
  const clocks = () => [svg, ...Array.from(svg.querySelectorAll("svg"))];
  const bar = document.createElement("div");
  bar.className = "cm-anim-controls";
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
    for (const s of clocks()) {
      if (paused) s.unpauseAnimations();
      else s.pauseAnimations();
    }
    paused = !paused;
    show();
  });
  const replay = button("從頭播放", () => {
    for (const s of clocks()) {
      s.setCurrentTime(0);
      s.unpauseAnimations();
    }
    paused = false;
    show();
  });
  replay.textContent = "⟲ 重播";
  show();
  return bar;
}
