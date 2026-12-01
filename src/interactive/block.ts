// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 白板上的互動網頁區塊（SPEC §9.3）：白板的即時預覽、閱讀模式、⛶ 放大的大視窗共用。
 *
 * - 上方一行：🧪 圖說、⛶ 放大、↻ 重新開始（沒有編輯按鈕：人不編輯 HTML）。
 * - 捲到看得見時自動載入；同一份白板同時最多 4 個在跑（RunLimiter），超過時停掉最久沒看到的那一個，
 *   換成預覽圖加「▶ 開始」，點一下接著存的進度開始。
 * - 執行錯誤、沒載入的檔案、被擋下的連網、進度太大，在區塊下方用一行字說明，不蓋住內容。
 */
import { clampFrameHeight, FRAME_INITIAL_HEIGHT, mountFrame, SAVE_TOO_LARGE, type FrameServer, type FrameSource, type MountedFrame } from "./frame";
import { loadLib } from "./libs";
import { appTheme, assemblePage } from "./page";
import type { InteractiveRef } from "./paths";
import type { InteractiveStates } from "./state";

export const MAX_RUNNING = 4;

/** 在跑的一個區塊：seen 是最後一次進入或離開畫面的時間，visible 是現在看不看得到 */
export interface RunEntry {
  stop(): void;
  seen: number;
  visible: boolean;
}

/**
 * 同一份白板同時在跑的互動網頁（3D 畫布有數量上限）。超過時停掉最久沒看到的那一個：
 * 看不到的先停（離開畫面最久的先），都看得到時才停最早進入畫面的；不會停掉自己。
 * （子 agent 複查 P3：原本只記進入畫面的時間，一直停在畫面上的那一個反而最先被停掉）
 */
export class RunLimiter {
  private running: RunEntry[] = [];
  constructor(private max = MAX_RUNNING) {}
  acquire(entry: RunEntry): void {
    if (!this.running.includes(entry)) this.running.push(entry);
    while (this.running.length > this.max) {
      const victim = this.running.filter((r) => r !== entry).sort((a, b) => Number(a.visible) - Number(b.visible) || a.seen - b.seen)[0];
      if (!victim) break;
      this.release(victim);
      victim.stop();
    }
  }
  release(entry: RunEntry): void {
    this.running = this.running.filter((r) => r !== entry);
  }
  get count(): number {
    return this.running.length;
  }
}

/** 白板上的一個區塊（登記在 BlockRegistry）：scope 是即時預覽（board）或閱讀模式（read） */
export interface RegisteredBlock {
  key: string;
  scope: "board" | "read";
  /** 先停下（寫入進度），顯示原因；release 時再接著跑 */
  hold(reason: string): void;
  release(): void;
}

/**
 * 同一份白板的區塊（子 agent 複查 P2）：
 * - 閱讀模式時，即時預覽（被藏起來的編輯器）裡的區塊停下：不然同一個嵌入同時跑兩份，聲音照響、互相蓋掉進度。
 * - 大視窗開著某一個嵌入（同一個網頁、同一個起始值）時，白板上同一個嵌入都停下，關掉後接著最新的進度；
 *   這段時間 CodeMirror 重建的區塊也一樣停著。
 */
export class BlockRegistry {
  private blocks = new Set<RegisteredBlock>();
  private away = new Map<string, number>();
  private reading = false;

  static keyOf(ref: InteractiveRef): string {
    return `${ref.path}#${ref.paramsKey}`;
  }

  /** 登記；回傳現在要不要停著（原因） */
  add(b: RegisteredBlock): string | null {
    this.blocks.add(b);
    return this.heldReason(b);
  }

  remove(b: RegisteredBlock): void {
    this.blocks.delete(b);
  }

  heldReason(b: Pick<RegisteredBlock, "key" | "scope">): string | null {
    if ((this.away.get(b.key) ?? 0) > 0) return "在大視窗裡";
    if (this.reading && b.scope === "board") return "在閱讀模式裡";
    return null;
  }

  /** 大視窗開了這個嵌入 */
  enter(key: string): void {
    const n = (this.away.get(key) ?? 0) + 1;
    this.away.set(key, n);
    if (n === 1) for (const b of [...this.blocks]) if (b.key === key) b.hold("在大視窗裡");
  }

  /** 大視窗關了 */
  leave(key: string): void {
    const n = (this.away.get(key) ?? 0) - 1;
    if (n > 0) return void this.away.set(key, n);
    this.away.delete(key);
    for (const b of [...this.blocks]) if (b.key === key && !this.heldReason(b)) b.release();
  }

  /** 進出閱讀模式 */
  setReading(on: boolean): void {
    if (this.reading === on) return;
    this.reading = on;
    for (const b of [...this.blocks]) {
      if (b.scope !== "board") continue;
      const why = this.heldReason(b);
      if (why) b.hold(why);
      else b.release();
    }
  }
}

export interface InteractiveHost {
  /** 網頁的原始碼（相對於這一刷資料夾的路徑）；找不到時 null */
  html(path: string): Promise<string | null>;
  /** 預覽圖（SVG 文字）；沒有時 null */
  preview(path: string): Promise<string | null>;
  /** 存進度；沒有時不存（例如連結開的、不在 interactive/ 的網頁） */
  states?: InteractiveStates;
  /** 操作回報（累積在對話輸入框上方） */
  report?(caption: string, path: string, text: string): void;
  /** ⛶ 放大：開大視窗（大視窗自己在 registry 登記這個嵌入）；沒有時不顯示按鈕 */
  enlarge?(ref: InteractiveRef, caption: string): void;
  /** 同一份白板的區塊（閱讀模式、大視窗開著時停下同一個嵌入）；沒有時各自跑 */
  registry?: BlockRegistry;
  confirm(message: string): Promise<boolean>;
  limiter: RunLimiter;
  /** 桌面版：存成暫存檔、用 asset 網址載入（另一個程序）；沒有時用 srcdoc */
  server?: FrameServer;
}

export interface BlockOptions {
  /** large：大視窗（一開始就跑、比較高、不受同時幾個的限制） */
  mode: "inline" | "large";
  /** 白板上的區塊在哪裡：即時預覽（board，預設）或閱讀模式（read） */
  scope?: "board" | "read";
}

export interface InteractiveBlock {
  el: HTMLElement;
  destroy(): void;
}

function button(text: string, title: string, run: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "interactive-btn";
  b.textContent = text;
  b.title = title;
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    run();
  });
  return b;
}

export function buildInteractiveBlock(ref: InteractiveRef, caption: string, host: InteractiveHost, opt: BlockOptions): InteractiveBlock {
  const large = opt.mode === "large";
  const el = document.createElement("div");
  el.className = `interactive-block${large ? " interactive-large" : ""}`;
  const bar = document.createElement("div");
  bar.className = "interactive-bar";
  const title = document.createElement("span");
  title.className = "interactive-title";
  title.textContent = `🧪 ${caption || "互動模擬"}`;
  bar.appendChild(title);
  const stage = document.createElement("div");
  stage.className = "interactive-stage";
  const notes = document.createElement("div");
  notes.className = "interactive-notes";
  notes.hidden = true;
  el.append(bar, stage, notes);

  let frame: MountedFrame | null = null;
  /** 桌面版的暫存檔（拿掉 iframe 時刪掉） */
  let served: { release(): void } | null = null;
  let destroyed = false;
  /** 第幾次開始（停掉、重新開始之後，晚到的載入不用） */
  let run = 0;
  let visible = false;
  /** 停著的原因（大視窗開著同一個嵌入、閱讀模式）：這時不跑，也沒有 ▶ */
  let held: string | null = null;
  /** 停下之前在跑（release 時接著跑） */
  let resumeAfter = false;
  /** 開始了、還沒停 */
  let active = false;
  /** 開始過沒有（第一次看到時才自動開始） */
  let started = false;
  /** 同時太多被停掉的：要點 ▶ 才開始，不因為又捲回來就自動開始（免得互相擠掉） */
  let evicted = false;
  const entry: RunEntry = { stop: () => stop(true), seen: 0, visible: false };

  // ---- 說明 ----
  const errors: string[] = [];
  const files = new Set<string>();
  const nets = new Set<string>();
  /** 網頁想用、被擋下的子框架、shadow DOM、document.write（組網頁時拿掉的也算） */
  const frames = new Set<string>();
  /** 點了的連結：互動網頁裡的連結不會開（SPEC §9.3） */
  const links = new Set<string>();
  let tooLarge = false;
  let missing: string | null = null;
  const renderNotes = () => {
    const lines: string[] = [];
    if (missing) lines.push(missing);
    if (errors.length) lines.push(`執行錯誤：${errors[0]}${errors.length > 1 ? `（另有 ${errors.length - 1} 個）` : ""}`);
    if (files.size) lines.push(`這個網頁引用了 ${[...files].slice(0, 5).join("、")}${files.size > 5 ? " 等" : ""}，沒有載入（互動網頁要是單一檔案）`);
    if (nets.size) lines.push(`這個網頁想連網（${[...nets].slice(0, 3).join("、")}），已擋下`);
    if (frames.size) lines.push(`這個網頁想用${[...frames].slice(0, 3).join("、")}，已擋下（互動網頁不能用，免得把資料送出去）`);
    if (links.size) lines.push(`互動網頁裡的連結不會開（${[...links].slice(0, 3).join("、")}${links.size > 3 ? " 等" : ""}）；要開檔案、網址，請用白板上的連結`);
    if (tooLarge) lines.push("進度太大（超過 100 KB），沒有存");
    notes.textContent = "";
    for (const l of lines) {
      const d = document.createElement("div");
      d.textContent = l;
      notes.appendChild(d);
    }
    notes.hidden = !lines.length;
  };
  const resetNotes = () => {
    errors.length = 0;
    files.clear();
    nets.clear();
    frames.clear();
    links.clear();
    tooLarge = false;
    missing = null;
    renderNotes();
  };

  // ---- 預覽圖（還沒開始、停掉時） ----
  const showPoster = (text?: string) => {
    stage.textContent = "";
    stage.style.height = "";
    const poster = document.createElement("div");
    poster.className = "interactive-poster";
    const img = document.createElement("img");
    img.alt = caption || "互動模擬";
    img.draggable = false;
    void host.preview(ref.path).then((svg) => {
      if (!svg || destroyed) return;
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      poster.classList.add("has-preview");
    });
    poster.appendChild(img);
    const card = document.createElement("div");
    card.className = "interactive-card";
    card.textContent = text ?? (caption || "互動模擬");
    poster.appendChild(card);
    if (!held) poster.appendChild(button("▶ 開始", "開始這個互動模擬（接著上次存的進度）", () => void start()));
    stage.appendChild(poster);
  };

  /** 拿掉 iframe；桌面版的暫存檔一起刪掉 */
  const dropFrame = () => {
    frame?.destroy();
    frame = null;
    served?.release();
    served = null;
  };

  const stop = (byLimiter = false) => {
    run++;
    active = false;
    if (frame) void host.states?.flush();
    dropFrame();
    host.limiter.release(entry);
    evicted = byLimiter;
    if (!destroyed) showPoster(byLimiter ? "同時在跑的模擬太多，先停下這一個" : (held ?? undefined));
  };

  const start = async () => {
    if (destroyed || held) return;
    evicted = false;
    active = true;
    started = true;
    const my = ++run;
    dropFrame();
    entry.seen = Date.now();
    if (!large) host.limiter.acquire(entry);
    stage.textContent = "";
    const loading = document.createElement("div");
    loading.className = "interactive-loading";
    loading.textContent = "載入中…";
    stage.appendChild(loading);
    resetNotes();
    let html: string | null;
    let saved: unknown = null;
    try {
      html = await host.html(ref.path);
      if (html != null && host.states) saved = await host.states.load(ref.path, ref.paramsKey);
    } catch (e) {
      html = null;
      missing = `讀不到這個互動網頁：${(e as Error).message}`;
    }
    if (my !== run || destroyed) return;
    if (html == null) {
      missing ??= `找不到這個互動網頁：${ref.path}`;
      renderNotes();
      host.limiter.release(entry);
      stage.textContent = "";
      return;
    }
    let source: FrameSource;
    try {
      // 桌面版：存成暫存檔、用 asset 網址載入（另一個程序）；網頁引用旁邊的檔案時，被擋下的網址在 asset 的 origin 底下
      const origin = host.server ? await host.server.origin() : location.origin;
      const assembled = await assemblePage(html, { inApp: true, params: ref.params, saved, theme: appTheme(), appOrigin: origin, loadLib });
      const page = assembled.html;
      // 組網頁時拿掉的子框架、會連網的 <link>：一起說明
      if (assembled.removed.length) {
        for (const r of assembled.removed) frames.add(r);
        renderNotes();
      }
      if (host.server) {
        const put = await host.server.put(page);
        if (my !== run || destroyed) return put.release();
        served = put;
        source = { src: put.url };
      } else source = { srcdoc: page };
    } catch (e) {
      if (my !== run || destroyed) return;
      missing = `載入失敗：${(e as Error).message}`;
      renderNotes();
      host.limiter.release(entry);
      stage.textContent = "";
      return;
    }
    if (my !== run || destroyed) return;
    stage.textContent = "";
    const vh = () => window.innerHeight || 800;
    const initial = large ? Math.round(vh() * 0.7) : FRAME_INITIAL_HEIGHT;
    frame = mountFrame(
      stage,
      source,
      {
        // 原生防護在執行中失效：iframe 已經被拿掉；刪暫存檔、讓出名額、寫明原因（外部審查 P2）
        killed: (reason) => {
          if (my !== run || destroyed) return;
          run++;
          active = false;
          void host.states?.flush();
          dropFrame();
          host.limiter.release(entry);
          missing = `載入失敗：${reason}`;
          renderNotes();
          stage.textContent = "";
        },
        height: (h) => {
          if (frame) frame.frame.style.height = `${large ? Math.max(initial, clampFrameHeight(h, vh(), 0.85)) : clampFrameHeight(h, vh())}px`;
        },
        report: (text) => host.report?.(caption, ref.path, text),
        save: (json) => {
          if (!host.states) return;
          const tooBig = () => {
            if (tooLarge) return;
            tooLarge = true;
            renderNotes();
          };
          // 太大的連傳都沒有傳過來（只有記號）
          if (json === SAVE_TOO_LARGE) return tooBig();
          void host.states.save(ref.path, ref.paramsKey, json).then((r) => {
            if (r === "too-large") tooBig();
          });
        },
        error: (text) => {
          if (errors.length < 20 && !errors.includes(text)) {
            errors.push(text);
            renderNotes();
          }
        },
        blocked: (kind, uri) => {
          if (kind === "file") files.add(uri || "（旁邊的檔案）");
          else if (kind === "frame") frames.add(uri);
          else if (kind === "link") {
            if (links.size < 20) links.add(uri);
          } else if (kind === "net") {
            let h = uri;
            try {
              h = new URL(uri).host || uri;
            } catch {
              /* 照原樣 */
            }
            nets.add(h);
          } else return;
          renderNotes();
        },
      },
      { title: caption || "互動模擬", height: initial },
    );
  };

  // ---- 停下、接著跑（BlockRegistry：閱讀模式、大視窗開著同一個嵌入） ----
  const me: RegisteredBlock = {
    key: BlockRegistry.keyOf(ref),
    scope: opt.scope ?? "board",
    hold(reason) {
      if (destroyed) return;
      resumeAfter ||= active;
      held = reason;
      // 在跑的停下（寫入進度）；沒在跑的只換說明（子 agent 第 2 次複查 P3：原本一律 stop，還沒開始過的之後就不會自動開始）
      if (active) stop();
      else showPoster(reason);
    },
    release() {
      if (destroyed || !held) return;
      held = null;
      const again = resumeAfter || (visible && !started);
      resumeAfter = false;
      if (again) void start();
      else showPoster();
    },
  };

  // ---- 按鈕 ----
  if (host.enlarge && !large) {
    bar.appendChild(
      button("⛶ 放大", "開到大視窗（接著目前的進度）", () => {
        if (held) return;
        // 大視窗在 registry 登記這個嵌入：白板上同一個嵌入（含這一個）都停下，關掉後接著跑
        host.enlarge!(ref, caption);
      }),
    );
  }
  bar.appendChild(
    button("↻ 重新開始", "清掉存的進度，從頭開始", () => {
      void (async () => {
        if (held) return;
        if (host.states && (await host.states.has(ref.path, ref.paramsKey))) {
          if (!(await host.confirm("清掉這個模擬存的進度，從頭開始？"))) return;
          // 先停下（之後網頁送來的進度不收），再清掉（子 agent 複查 P3：原本清掉之後，還在跑的網頁又存回去）
          stop();
          await host.states.clear(ref.path, ref.paramsKey);
        }
        if (!destroyed && !held) void start();
      })();
    }),
  );

  // ---- 什麼時候跑 ----
  let io: IntersectionObserver | null = null;
  if (!large) held = host.registry?.add(me) ?? null;
  if (large) void start();
  else {
    showPoster(held ?? undefined);
    if (typeof IntersectionObserver === "function") {
      io = new IntersectionObserver((list) => {
        for (const e of list) {
          visible = e.isIntersecting;
          entry.visible = visible;
          entry.seen = Date.now();
          // 第一次看到才自動開始：停掉的（同時太多）、找不到檔案的、停著的不自動開始
          if (visible && !frame && !held && !evicted && !started) void start();
        }
      });
      io.observe(el);
    }
  }

  return {
    el,
    destroy() {
      if (destroyed) return;
      host.registry?.remove(me);
      io?.disconnect();
      stop();
      destroyed = true;
      stage.textContent = "";
    },
  };
}
