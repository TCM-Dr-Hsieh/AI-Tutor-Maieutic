// @vitest-environment jsdom
/**
 * 語意搜尋索引的區塊（SPEC §8.4.2、§12.8）：快速學習的章節主頁、專案封面頁。
 * 狀態文字、重建索引、全部重算（先確認：段數；外部服務時寫明會再送一次）、內容改了重讀。
 * 向量服務用假的 fetch（字元雙字組雜湊）。
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalize, type EmbedFn, type SemanticConfig } from "../agent/semantic";
import type { PackJson } from "../pack/types";
import { buildQuickIndex } from "../quick/searchIndex";
import { buildPackIndex } from "../session/semanticIndex";
import { createChapter, createNote, writeIntro } from "../quick/store";
import { setCurrentSemantic } from "../session/indexJobs";
import { writeText } from "../storage/fs";
import { MemoryStore } from "../storage/memory";
import IndexPanel from "./IndexPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const vec = (t: string) => {
  const v = new Array<number>(64).fill(0);
  for (let i = 0; i + 1 < t.length; i++) v[(t.charCodeAt(i) * 31 + t.charCodeAt(i + 1)) % 64] += 1;
  return [...normalize(v)];
};

const cfg = (over: Partial<SemanticConfig> = {}): SemanticConfig => ({ baseUrl: "http://127.0.0.1:1234/v1", model: "fake-embed", chunkChars: 60, overlapChars: 0, topK: 3, queryPrefix: "", ...over });

let root: Root | null = null;
let host: HTMLDivElement;
/** 送到向量服務的段落 */
let sent: string[] = [];

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  sent = [];
  setCurrentSemantic(undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const input = (JSON.parse(String(init.body)) as { input: string[] }).input;
      sent.push(...input);
      return new Response(JSON.stringify({ data: input.map((t, i) => ({ index: i, embedding: vec(t) })) }), { status: 200 });
    }),
  );
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

async function waitFor(cond: () => boolean, what: string) {
  for (let i = 0; i < 300 && !cond(); i++) await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
  if (!cond()) throw new Error(`等不到：${what}\n畫面：${host.textContent}`);
}

const buttons = (label: string, scope: ParentNode = host) => [...scope.querySelectorAll("button")].filter((b) => b.textContent?.trim() === label);
const panelButton = (label: string) => buttons(label, host.querySelector(".index-panel")!)[0];
const dialog = () => host.querySelector('[role="dialog"]');
const click = (el: Element | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));

async function chapterStore() {
  const store = new MemoryStore();
  const c = await createChapter(store, "細胞");
  // 好幾段（每段 60 字以內，一行一段）：全部重算和重建索引送出的段數才分得出來
  await writeIntro(
    store,
    c.id,
    ["範圍：第 3 章，細胞的構造與功能。", "粒線體是細胞的能量工廠，進行細胞呼吸、產生 ATP，需要氧氣。", "細胞膜是磷脂雙層，控制物質進出；被動運輸不耗能，主動運輸要消耗 ATP。", "核糖體負責製造蛋白質，內質網與高基氏體負責修飾、包裝與運送。", "葉綠體進行光合作用，把光能轉成化學能，存在葡萄糖裡。"].join(String.fromCharCode(10)),
  );
  return { store, c };
}

describe("快速學習的章節主頁（SPEC §8.4.2）", () => {
  it("還沒建立 → 重建索引 → 已建立；全部重算先確認段數（本機服務不提送出），確認後全部重算", async () => {
    const { store, c } = await chapterStore();
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: cfg(), target: { kind: "quick", chapter: c } })));
    await waitFor(() => /還沒建立（這一章約 \d+ 段）/.test(host.textContent ?? ""), "還沒建立");
    expect(host.textContent).toContain("課程簡介、共用資源與各筆記");
    expect(panelButton("全部重算")).toBeUndefined();
    await click(panelButton("重建索引"));
    await waitFor(() => (host.textContent ?? "").includes("已建立："), "已建立");
    const total = Number(/已建立：(\d+) 段，模型 fake-embed，/.exec(host.textContent ?? "")![1]);
    expect(total).toBeGreaterThan(2);
    expect(sent).toHaveLength(total);
    await click(panelButton("全部重算"));
    expect(dialog()?.textContent).toContain(`全部 ${total} 段`);
    expect(dialog()?.textContent).toContain("這一章");
    expect(dialog()?.textContent).not.toContain("不在這台電腦上");
    expect(dialog()?.textContent).not.toContain("不能語意搜尋");
    await click(buttons("全部重算", dialog()!)[0]);
    expect(dialog()).toBeNull();
    await waitFor(() => sent.length === total * 2 && (host.textContent ?? "").includes("已建立："), "全部重算完成");
  });

  it("外部服務：確認視窗寫明會再送一次；取消就不送", async () => {
    const { store, c } = await chapterStore();
    const ext = cfg({ baseUrl: "https://api.example.com/v1" });
    await buildQuickIndex(store, c, ext, async (inputs) => inputs.map((t) => new Float32Array(vec(t))));
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: ext, target: { kind: "quick", chapter: c } })));
    await waitFor(() => (host.textContent ?? "").includes("已建立："), "已建立");
    await click(panelButton("全部重算"));
    expect(dialog()?.textContent).toContain("向量服務不在這台電腦上");
    expect(dialog()?.textContent).toContain("https://api.example.com/v1");
    await click(buttons("取消", dialog()!)[0]);
    expect(dialog()).toBeNull();
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(sent).toEqual([]);
  });

  it("沒有可以搜尋的文字：說明，沒有按鈕；內容改了（refresh 變了）重讀狀態", async () => {
    const store = new MemoryStore();
    const c = await createChapter(store, "空的章節");
    await createNote(store, c.id, "還沒寫");
    // 每次重畫都給同樣的設定與章節物件：重讀只能是 refresh 變了造成的
    const same = cfg();
    const target = { kind: "quick" as const, chapter: c };
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: same, target, refresh: "0" })));
    await waitFor(() => (host.textContent ?? "").includes("這一章還沒有可以搜尋的文字"), "沒有內容");
    expect(panelButton("重建索引")).toBeUndefined();
    expect(panelButton("全部重算")).toBeUndefined();
    await writeIntro(store, c.id, "新寫的課程簡介：光合作用。");
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: same, target, refresh: "1" })));
    await waitFor(() => /還沒建立（這一章約 \d+ 段）/.test(host.textContent ?? ""), "重讀後還沒建立");
    await click(panelButton("重建索引"));
    await waitFor(() => (host.textContent ?? "").includes("已建立："), "已建立");
    await writeIntro(store, c.id, "改過的課程簡介：光合作用與細胞呼吸，兩者的能量轉換方向相反。");
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: same, target, refresh: "2" })));
    await waitFor(() => /有 \d+ 段還沒算（共 \d+ 段；AI 搜尋時也會自動補算）/.test(host.textContent ?? ""), "有段落還沒算");
  });
});

describe("讀狀態的先後", () => {
  it("晚到的舊狀態不蓋掉新的", async () => {
    const { store: inner, c } = await chapterStore();
    // 讀向量快取（狀態的最後一步）時先停住：第一次讀的段落已經切好了，結果晚一點才回來
    let release!: () => void;
    let hold: Promise<void> | null = new Promise<void>((r) => (release = r));
    const store = new Proxy(inner, {
      get(t, k) {
        const v = Reflect.get(t, k) as unknown;
        if (typeof v !== "function") return v;
        return async (...args: unknown[]) => {
          if (hold && typeof args[0] === "string" && args[0].endsWith("index/meta.json")) await hold;
          return (v as (...a: unknown[]) => unknown).apply(t, args);
        };
      },
    }) as MemoryStore;
    const same = cfg();
    const target = { kind: "quick" as const, chapter: c };
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: same, target, refresh: "0" })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    // 課程簡介清空之後重讀：新的結果先回來
    const first = hold;
    hold = null;
    await writeIntro(inner, c.id, "");
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: same, target, refresh: "1" })));
    await waitFor(() => (host.textContent ?? "").includes("這一章還沒有可以搜尋的文字"), "新的狀態");
    // 舊的那一次（課程簡介還在時切的段落）這時才回來：不用它
    release();
    await first;
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(host.textContent).toContain("這一章還沒有可以搜尋的文字");
    expect(host.textContent).not.toContain("還沒建立");
  });
});

describe("專案封面頁（SPEC §12.8）", () => {
  it("學習包：狀態文字照舊；全部重算的確認寫「這個學習包」", async () => {
    const store = new MemoryStore();
    const pack = { title: "生物", overview: { title: "總覽" }, chapters: [] } as unknown as PackJson;
    await writeText(store, "projects/panel-p/pack/overview/lecture.md", "---\ntitle: 總覽\n---\n\n這門課介紹細胞與生命：粒線體、細胞膜、核糖體。");
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: cfg(), target: { kind: "pack", projectId: "panel-p", pack } })));
    await waitFor(() => /還沒建立（這個學習包約 \d+ 段）/.test(host.textContent ?? ""), "還沒建立");
    expect(host.textContent).toContain("講義、題目與影片字幕");
    await click(panelButton("重建索引"));
    await waitFor(() => (host.textContent ?? "").includes("已建立："), "已建立");
    await click(panelButton("全部重算"));
    expect(dialog()?.textContent).toContain("這個學習包");
    expect(dialog()?.textContent).toContain("重算完成之前，家教、總導師不能語意搜尋這個學習包");
    await click(buttons("取消", dialog()!)[0]);
  });

  it("建立到一半取消（超過 10 批，已經存了一部分）：寫「上次建立沒有完成」，不是「學習包改過」", async () => {
    const store = new MemoryStore();
    const pack = { title: "生物", overview: { title: "總覽" }, chapters: [] } as unknown as PackJson;
    const NL = String.fromCharCode(10);
    // 每段 60 字約兩行：400 行約 200 段，超過 10 批（160 段）
    const body = Array.from({ length: 400 }, (_, i) => `第 ${i + 1} 段：細胞的構造與功能，粒線體與細胞膜 ${i}`).join(NL);
    await writeText(store, "projects/panel-q/pack/overview/lecture.md", ["---", "title: 總覽", "---", "", body].join(NL));
    let batches = 0;
    const stop: EmbedFn = async (inputs) => {
      batches++;
      if (batches > 10) throw new DOMException("已取消", "AbortError");
      return inputs.map((t) => new Float32Array(vec(t)));
    };
    await expect(buildPackIndex(store, "panel-q", pack, cfg(), stop)).rejects.toThrow("已取消");
    await act(async () => root!.render(createElement(IndexPanel, { store, cfg: cfg(), target: { kind: "pack", projectId: "panel-q", pack } })));
    await waitFor(() => /上次建立沒有完成，有 \d+ 段還沒算；建好之前 AI 不能語意搜尋這個學習包。/.test(host.textContent ?? ""), "上次建立沒有完成");
    expect(host.textContent).not.toContain("學習包改過");
  });
});

describe("接到畫面上（SPEC §8.4.2、§8.4.7）", () => {
  const src = (p: string) => readFileSync(p, "utf8");

  it("章節主頁：開啟語意搜尋時，在共用資源和學習筆記之間；App、QuickView 把設定傳下去", () => {
    const home = src("src/quick/ChapterHome.tsx");
    const at = home.indexOf("<IndexPanel");
    expect(at).toBeGreaterThan(home.indexOf("quick-resource-list"));
    expect(at).toBeLessThan(home.indexOf('t("quick.notes")'));
    // 筆記清單讀好才顯示（不然一打開就讀兩次狀態）
    expect(home).toMatch(/\{props\.semantic && notes && \(\s*<IndexPanel\s+store=\{store\}\s+cfg=\{props\.semantic\}\s+target=\{indexTarget\}/);
    // 課程簡介存好之後等 5 秒才重讀（一直在打字就一直延後）
    expect(home).toMatch(/introIndexTimer\.current = setTimeout\(\(\) => setIndexTick\(\(n\) => n \+ 1\), 5000\);/);
    expect(src("src/quick/QuickView.tsx")).toMatch(/semantic=\{props\.semantic\}/);
    expect(src("src/app/App.tsx")).toMatch(/<QuickView[\s\S]{0,400}semantic=\{semantic\}/);
  });

  it("總導師搜尋時不沿用這一輪開始時的「已建立」清單：每次搜尋看當下的狀態（另一個 AI 第三次審查 P3）", () => {
    const mentor = src("src/mentor/MentorView.tsx");
    expect(mentor).toMatch(/semanticSearch\(store, vfs, args, sem, guardedEmbed\(sem\), conn\.llm\.signal, undefined, guardedRerank\(sem\)\)/);
  });

  it("刪除章節時先停止它的索引工作", () => {
    expect(src("src/app/App.tsx")).toMatch(/deleteWithView\(\s*h,\s*\(\) => \{\s*cancelQuickIndex\(id\);\s*return deleteChapter\(store, id\);\s*\},\s*true,?\s*\)/);
  });
});
