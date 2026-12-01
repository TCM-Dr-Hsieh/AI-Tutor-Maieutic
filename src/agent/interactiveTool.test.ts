import { describe, expect, it, vi } from "vitest";
import { executeTool, toolsForMode, type InteractiveAccess, type WhiteboardHost } from "./tools";
import { GUIDES, guidesForTools, requiredGuides } from "./guides";
import { usedLibs } from "../interactive/page";
import type { InteractiveCheck } from "../interactive/check";
import type { ProbeRun } from "../interactive/probe";

const ok: InteractiveCheck = { ready: true, errors: [], files: [], nets: [], links: [], frames: [], consoles: [] };
const emptyRun = (): ProbeRun => ({ ready: true, load: { label: "載入時", errors: [], reports: [], consoles: [], blocked: [] }, lines: [], images: [], notes: [], pageErrors: [] });

type Page = { path: string; html: string; params: Record<string, string>; saved: unknown; interactive: boolean };

function setup(md = "第一行\n第二行", check: Partial<InteractiveCheck> = {}, files: Record<string, string> = {}, extra: { run?: Partial<ProbeRun>; pages?: Record<string, Page> } = {}) {
  const board = { md };
  const written: Array<{ title: string; html: string; preview?: string }> = [];
  const interactive: InteractiveAccess = {
    check: vi.fn(async () => ({ ...ok, ...check })),
    write: vi.fn(async (title: string, html: string, preview?: string) => {
      written.push({ title, html, preview });
      return `interactive/${title}-ab${written.length}c.html`;
    }),
    probe: vi.fn(async () => ({ ...emptyRun(), ...(extra.run ?? {}) })),
    open: vi.fn(async (path: string, fresh: boolean) => {
      const p = extra.pages?.[path.split("#")[0]];
      return p ? { ...p, saved: fresh ? null : p.saved } : null;
    }),
  };
  const host = {
    getMarkdown: () => board.md,
    applyAgentEdit: (m: string) => void (board.md = m),
    saveFigure: () => undefined,
    getFigure: () => undefined,
    interactive,
    vfs: { file: async (p: string) => (files[p] !== undefined ? { path: p, bytes: async () => new TextEncoder().encode(files[p]) } : undefined) },
  } as unknown as WhiteboardHost;
  return { board, host, interactive, written };
}

const turn = (mode: "chat" | "hint" | "teach" = "chat") => ({ mode, boardEdits: 0, interactive: true });

describe("make_interactive（SPEC §9.3）", () => {
  it("先在背景檢查，沒問題才存檔、插入白板（前後空一行）；回報檢查結果", async () => {
    const { board, host, interactive, written } = setup();
    const r = await executeTool("make_interactive", { caption: "彈簧模擬", html: "<p>x</p>", preview_svg: "<svg viewBox='0 0 1 1'/>", insert_before_line: 2 }, host, turn());
    expect(r.ok).toBe(true);
    expect(interactive.check).toHaveBeenCalledWith("<p>x</p>", {});
    expect(written).toEqual([{ title: "彈簧模擬", html: "<p>x</p>", preview: "<svg viewBox='0 0 1 1'/>" }]);
    expect(board.md).toBe("第一行\n\n![彈簧模擬](interactive/彈簧模擬-ab1c.html)\n\n第二行");
    expect(r.content).toContain("檢查：載入正常");
    expect(r.summary).toBe("互動網頁：彈簧模擬");
  });

  it("載入時有執行錯誤：不存、不放上白板，把錯誤回給 AI", async () => {
    const { board, host, written } = setup("a", { errors: ["THREE is not defined（第 3 行）"] });
    const r = await executeTool("make_interactive", { caption: "x", html: "<p>x</p>", insert_before_line: 1 }, host, turn());
    expect(r.ok).toBe(false);
    expect(r.content).toContain("THREE is not defined");
    expect(r.content).toContain("沒有放上白板");
    expect(written).toEqual([]);
    expect(board.md).toBe("a");
  });

  it("檢查或照 test 試玩時按了停止（AbortError）：不存、不放上白板（外部審查 P2）", async () => {
    const stopped = () => Promise.reject(new DOMException("已停止", "AbortError"));
    const a = setup("a");
    vi.mocked(a.interactive.check).mockImplementationOnce(stopped);
    const r1 = await executeTool("make_interactive", { caption: "x", html: "<p>x</p>", insert_before_line: 1 }, a.host, turn());
    expect(r1.ok).toBe(false);
    expect(a.written).toEqual([]);
    expect(a.board.md).toBe("a");
    const b = setup("a");
    vi.mocked(b.interactive.probe).mockImplementationOnce(stopped);
    const r2 = await executeTool("make_interactive", { caption: "x", html: "<p>x</p>", insert_before_line: 1, test: [{ action: "read", target: "a" }] }, b.host, turn());
    expect(r2.ok).toBe(false);
    expect(b.written).toEqual([]);
    expect(b.board.md).toBe("a");
  });

  it("想連網、引用旁邊的檔案、沒有載入完成：照樣放上，請 AI 修", async () => {
    const { board, host } = setup("a", { ready: false, nets: ["https://cdn.example.com/three.js"], files: ["ball.png"], consoles: ["小問題"] });
    const r = await executeTool("make_interactive", { caption: "x", html: "<p>x</p>", insert_before_line: 2 }, host, turn());
    expect(r.ok).toBe(true);
    expect(board.md).toContain("![x](interactive/x-ab1c.html)");
    for (const s of ["3 秒內沒有載入完成", "ball.png", "cdn.example.com", "小問題", 'replace_path: "interactive/x-ab1c.html"']) expect(r.content).toContain(s);
  });

  it("給了起始值、網頁卻沒有讀（沒有 wb.params、滑桿的 param）：照樣放上，請 AI 修；有讀的不提（SPEC §9.3；2026-12-01 使用者實測）", async () => {
    const { host } = setup("a");
    const r = await executeTool("make_interactive", { caption: "x", html: "<script>wb.slider({ min: 0, max: 1 })</script>", params: { k: 0.2 }, insert_before_line: 2 }, host, turn());
    expect(r.ok).toBe(true);
    for (const s of ["⚠ 檢查發現", "給了起始值（k），網頁卻沒有讀", "param", 'replace_path: "interactive/x-ab1c.html"']) expect(r.content).toContain(s);
    for (const html of [
      "<script>const k = Number(wb.params.k ?? 1)</script>",
      "<script>wb.slider({ min: 0, max: 1, param: 'k' })</script>",
      "<script>wb.slider({ min: 0, max: 1, param:\"k\" })</script>",
      // JSON 寫法、wb["params"]（子 agent 複查 P3）
      '<script>wb.slider({ "min": 0, "max": 1, "param": "k" })</script>',
      "<script>const k = wb['params'].k</script>",
    ]) {
      const ok = setup("a");
      const r2 = await executeTool("make_interactive", { caption: "x", html, params: { k: 0.2 }, insert_before_line: 2 }, ok.host, turn());
      expect(r2.content).toContain("載入正常，沒有錯誤");
    }
  });

  it("replace_path 換掉好幾個嵌入：每一個的起始值都算（第一個沒帶、第二個有帶也要提醒）；test 點到的連結也算要修的（外部審查 P3）", async () => {
    const md = "![a](interactive/old-abcd.html)\n中間\n![b](interactive/old-abcd.html#k=8)";
    const one = setup(md);
    const r = await executeTool("make_interactive", { caption: "新", html: "<p/>", replace_path: "interactive/old-abcd.html" }, one.host, turn());
    expect(r.content).toContain("給了起始值（k），網頁卻沒有讀");
    const line = { n: 1, label: "按「講義」", ok: true, text: "ok", bucket: { label: "按「講義」", errors: [], reports: [], consoles: [], blocked: [{ kind: "link", uri: "C:/x.pdf" }] } };
    const two = setup("a", {}, {}, { run: { lines: [line] } });
    const r2 = await executeTool("make_interactive", { caption: "x", html: "<p/>", insert_before_line: 2, test: [{ action: "click", target: "講義" }] }, two.host, turn());
    for (const s of ["⚠ 檢查發現", "寫成白板上的連結", "C:/x.pdf"]) expect(r2.content).toContain(s);
    expect(r2.content).not.toContain("載入正常，沒有錯誤");
  });

  it("網頁裡有連結：照樣放上，請 AI 改成白板上的連結（互動網頁裡的連結點不開，SPEC §9.3）", async () => {
    const { board, host } = setup("a", { links: ["C:/x.pdf"] });
    const r = await executeTool("make_interactive", { caption: "x", html: '<a href="C:/x.pdf">講義</a>', insert_before_line: 2 }, host, turn());
    expect(r.ok).toBe(true);
    expect(board.md).toContain("![x](interactive/x-ab1c.html)");
    for (const s of ["⚠ 檢查發現", "寫成白板上的連結", "C:/x.pdf", 'replace_path: "interactive/x-ab1c.html"']) expect(r.content).toContain(s);
    expect(r.content).not.toContain("載入正常，沒有錯誤");
  });

  it("Python 產生的 .html 用 source；起始值寫進嵌入的那一行", async () => {
    const { board, host, interactive } = setup("a", {}, { "/this/outputs/run-1-ab/plot.html": "<p>圖</p>" });
    const r = await executeTool("make_interactive", { caption: "圖表", source: "/this/outputs/run-1-ab/plot.html", params: { k: 8, on: true }, insert_before_line: 2 }, host, turn());
    expect(r.ok).toBe(true);
    expect(interactive.check).toHaveBeenCalledWith("<p>圖</p>", { k: "8", on: "true" });
    expect(board.md).toBe("a\n\n![圖表](interactive/圖表-ab1c.html#k=8&on=true)");
  });

  it("replace_path：換掉那一行（沒給起始值時沿用原本的）；找不到不檢查、不存", async () => {
    const { board, host, interactive } = setup("前\n![舊的](interactive/old-abcd.html#k=2)\n後");
    const r = await executeTool("make_interactive", { caption: "新版", html: "<p>2</p>", replace_path: "interactive/old-abcd.html" }, host, turn());
    expect(r.ok).toBe(true);
    expect(interactive.check).toHaveBeenCalledWith("<p>2</p>", { k: "2" });
    expect(board.md).toBe("前\n![新版](interactive/新版-ab1c.html#k=2)\n後");
    expect(r.content).toContain("舊版留著");
    const miss = await executeTool("make_interactive", { caption: "x", html: "<p>2</p>", replace_path: "interactive/none-abcd.html" }, host, turn());
    expect(miss.ok).toBe(false);
    expect(interactive.check).toHaveBeenCalledTimes(1);
    const bad = await executeTool("make_interactive", { caption: "x", html: "<p>2</p>", replace_path: "figures/a.svg" }, host, turn());
    expect(bad.content).toContain("interactive/");
  });

  it("replace_path：同一個網頁的每一個嵌入都換、各自保留起始值；帶 #起始值 只換那一個；給了 params 就用 params", async () => {
    const md = "![a](interactive/old-abcd.html#k=4)\n中間\n![b](interactive/old-abcd.html#k=8)\n![c](interactive/other-abcd.html)";
    const one = setup(md);
    expect((await executeTool("make_interactive", { caption: "新", html: "<p/>", replace_path: "interactive/old-abcd.html" }, one.host, turn())).ok).toBe(true);
    expect(one.board.md).toBe("![新](interactive/新-ab1c.html#k=4)\n中間\n![新](interactive/新-ab1c.html#k=8)\n![c](interactive/other-abcd.html)");
    const two = setup(md);
    const r = await executeTool("make_interactive", { caption: "新", html: "<p/>", replace_path: "interactive/old-abcd.html#k=8" }, two.host, turn());
    expect(r.content).toContain("第 3 行");
    expect(two.board.md).toBe("![a](interactive/old-abcd.html#k=4)\n中間\n![新](interactive/新-ab1c.html#k=8)\n![c](interactive/other-abcd.html)");
    const three = setup(md);
    await executeTool("make_interactive", { caption: "新", html: "<p/>", replace_path: "interactive/old-abcd.html", params: { k: 1 } }, three.host, turn());
    expect(three.board.md.split("\n").filter((l) => l.includes("#k=1")).length).toBe(2);
    const none = setup(md);
    expect((await executeTool("make_interactive", { caption: "新", html: "<p/>", replace_path: "interactive/old-abcd.html#k=99" }, none.host, turn())).ok).toBe(false);
  });

  it("參數不對：說明怎麼給", async () => {
    const { host } = setup();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ html: "<p/>", insert_before_line: 1 }, "caption"],
      [{ caption: "x", insert_before_line: 1 }, "要給 html"],
      [{ caption: "x", html: "<p/>", source: "/this/a.html", insert_before_line: 1 }, "只能給一個"],
      [{ caption: "x", html: "<p/>" }, "insert_before_line"],
      [{ caption: "x", html: "<p/>", preview_svg: "<png>", insert_before_line: 1 }, "preview_svg"],
      [{ caption: "x", html: "<p/>", params: [1], insert_before_line: 1 }, "params"],
      [{ caption: "x", html: "<p/>", params: { k: { a: 1 } }, insert_before_line: 1 }, "params"],
      [{ caption: "x", source: "/this/a.txt", insert_before_line: 1 }, "不是 .html"],
      [{ caption: "x", source: "/this/none.html", insert_before_line: 1 }, "找不到"],
    ];
    for (const [args, want] of cases) {
      const r = await executeTool("make_interactive", args, host, turn());
      expect(r.ok, JSON.stringify(args)).toBe(false);
      expect(r.content).toContain(want);
    }
  });

  it("只能讀資料的模式不能用；工具清單只在有提供、能寫白板時才有", async () => {
    const { host } = setup();
    const r = await executeTool("make_interactive", { caption: "x", html: "<p/>", insert_before_line: 1 }, host, turn("hint"));
    expect(r.ok).toBe(false);
    expect(r.content).toContain("不能修改白板");
    const names = (mode: "chat" | "hint", interactive: boolean) => toolsForMode(mode, { interactive }).map((t) => t.function.name);
    expect(names("chat", true)).toContain("make_interactive");
    expect(names("chat", false)).not.toContain("make_interactive");
    expect(names("hint", true)).not.toContain("make_interactive");
  });

  it("算一次畫圖：每一輪有上限", async () => {
    const { host } = setup();
    const t = { ...turn(), limits: { draw: 1, image: 4, anim: 10 } };
    expect((await executeTool("make_interactive", { caption: "a", html: "<p/>", insert_before_line: 1 }, host, t)).ok).toBe(true);
    const r = await executeTool("make_interactive", { caption: "b", html: "<p/>", insert_before_line: 1 }, host, t);
    expect(r.ok).toBe(false);
    expect(r.content).toContain("這一輪已經畫了 1 次");
  });

  it("每次用之前要讀「互動網頁指引」；指引裡的範例用到的套件認得出來", () => {
    expect(requiredGuides("make_interactive")).toEqual(["interactive"]);
    const g = GUIDES.interactive;
    expect(g.marker).toBe("【互動網頁指引 v1】");
    expect(g.tools).toEqual(["make_interactive", "try_interactive"]);
    const examples = [...g.text.matchAll(/```html\n([\s\S]*?)```/g)].map((m) => m[1]);
    // 滑桿、先畫預測、3D 骨架、拖放分類、2D 物理小遊戲（真的跑一遍：桌面版自我測試 interactive-guide-examples）
    expect(examples.length).toBe(5);
    expect(examples.map((ex) => usedLibs([ex]))).toEqual([[], [], ["three", "three-orbit"], [], ["matter"]]);
  });
});

describe("AI 試玩（SPEC §9.3「AI 試玩與截圖」）", () => {
  const autoplay = (errors: Array<{ label: string; text: string }> = []) => ({ total: 3, done: 3, errors, reports: ["按了開始"], stuck: false });

  it("make_interactive：自動試玩時有錯誤也不放上（說是哪一步）；沒錯時回報試了幾步", async () => {
    const bad = setup("a", { autoplay: autoplay([{ label: "按「開始」", text: "TypeError: x is undefined" }]) });
    const r = await executeTool("make_interactive", { caption: "彈簧", html: "<p/>", insert_before_line: 1 }, bad.host, turn());
    expect(r.ok).toBe(false);
    expect(r.content).toContain("自動試玩時網頁有執行錯誤");
    expect(r.content).toContain("按「開始」之後：TypeError: x is undefined");
    expect(bad.written).toEqual([]);
    const good = setup("a", { autoplay: autoplay() });
    const ok = await executeTool("make_interactive", { caption: "彈簧", html: "<p/>", insert_before_line: 1 }, good.host, turn());
    expect(ok.ok).toBe(true);
    expect(ok.content).toContain("檢查：載入正常，沒有錯誤。");
    expect(ok.content).toContain("自動試玩：找到 3 步、試了 3 步，沒有錯誤。");
    expect(ok.content).toContain("try_interactive");
  });

  it("make_interactive 的 test：檢查通過後另開一份照做；結果、截圖給 AI；步驟期間網頁有錯誤時不放上；寫錯的步驟不檢查", async () => {
    const shot = { label: "試玩截圖 1（網頁裡畫的）", dataUrl: "data:image/png;base64,AA==" };
    const line = { n: 1, label: "讀「週期」", ok: true, text: "2.221 s", bucket: { label: "讀「週期」", errors: [], reports: [], consoles: [], blocked: [] } };
    const good = setup("a", {}, {}, { run: { lines: [line], images: [shot] } });
    const r = await executeTool("make_interactive", { caption: "彈簧", html: "<p/>", params: { k: 8 }, insert_before_line: 1, test: [{ action: "read", target: "週期" }, { action: "screenshot" }] }, good.host, { ...turn(), modelImages: true });
    expect(r.ok).toBe(true);
    expect(good.interactive.probe).toHaveBeenCalledWith("<p/>", [{ action: "read", target: "週期" }, { action: "screenshot" }], { params: { k: "8" }, saved: null, title: "彈簧", images: true });
    expect(r.content).toContain("照 test 試玩：\n1. 讀「週期」 → 2.221 s");
    expect(r.content).toContain("網頁裡畫的截圖看不到捲軸");
    expect(r.images).toEqual([shot]);
    // 模型看不到圖：告訴試玩不要截
    const blind = setup();
    await executeTool("make_interactive", { caption: "b", html: "<p/>", insert_before_line: 1, test: [{ action: "screenshot" }] }, blind.host, { ...turn(), modelImages: false });
    expect((blind.interactive.probe as ReturnType<typeof vi.fn>).mock.calls[0][2]).toMatchObject({ images: false });
    // 步驟期間網頁有錯誤：不放上，截圖照樣給
    const bad = setup("a", {}, {}, { run: { pageErrors: ["按「開始」之後：ReferenceError: go is not defined"], images: [shot] } });
    const b = await executeTool("make_interactive", { caption: "彈簧", html: "<p/>", insert_before_line: 1, test: [{ action: "click", target: "開始" }] }, bad.host, turn());
    expect(b.ok).toBe(false);
    expect(b.content).toContain("照 test 試玩時網頁有執行錯誤");
    expect(b.images).toEqual([shot]);
    expect(bad.written).toEqual([]);
    // 寫錯的步驟：不檢查、不試玩
    const wrong = setup();
    const w = await executeTool("make_interactive", { caption: "彈簧", html: "<p/>", insert_before_line: 1, test: [{ action: "click" }] }, wrong.host, turn());
    expect(w.ok).toBe(false);
    expect(w.content).toContain("test：第 1 步（click）要給 target");
    expect(wrong.interactive.check).not.toHaveBeenCalled();
  });

  it("try_interactive：預設接著那個嵌入存的進度（fresh 從頭）；圖說照白板上那一行；不改白板；找不到、步驟寫錯時說明", async () => {
    const page = { path: "interactive/a-1x2y.html", html: "<p>彈簧</p>", params: { k: "8" }, saved: { A: 3 }, interactive: true };
    const { host, interactive, board } = setup("![彈簧模擬](interactive/a-1x2y.html#k=8)", {}, {}, { pages: { "interactive/a-1x2y.html": page } });
    const r = await executeTool("try_interactive", { path: "interactive/a-1x2y.html#k=8", steps: [{ action: "read", target: "週期" }] }, host, turn());
    expect(r.ok).toBe(true);
    expect(interactive.open).toHaveBeenCalledWith("interactive/a-1x2y.html#k=8", false);
    expect(interactive.probe).toHaveBeenCalledWith("<p>彈簧</p>", [{ action: "read", target: "週期" }], { params: { k: "8" }, saved: { A: 3 }, title: "彈簧模擬", images: true });
    expect(r.content).toContain("接著那個嵌入存的進度");
    expect(r.summary).toBe("🧪 試玩：彈簧模擬（1 步）");
    expect(r.modified).toBeFalsy();
    expect(board.md).toBe("![彈簧模擬](interactive/a-1x2y.html#k=8)");
    await executeTool("try_interactive", { path: "interactive/a-1x2y.html", steps: [{ action: "wait", ms: 1 }], fresh: true }, host, { ...turn(), modelImages: false });
    expect((interactive.probe as ReturnType<typeof vi.fn>).mock.calls[1][2]).toMatchObject({ saved: null, images: false });
    expect((await executeTool("try_interactive", { path: "interactive/none.html", steps: [{ action: "wait", ms: 1 }] }, host, turn())).content).toContain("找不到 interactive/none.html");
    expect((await executeTool("try_interactive", { path: "interactive/a-1x2y.html", steps: [] }, host, turn())).content).toContain("steps：");
    expect((await executeTool("try_interactive", { steps: [{ action: "wait", ms: 1 }] }, host, turn())).content).toContain("要給 path");
  });

  it("try_interactive：只能讀資料的模式也能用；算一次畫圖（和 make_interactive 合計）；要先讀指引", async () => {
    const names = (mode: "chat" | "hint") => toolsForMode(mode, { interactive: true }).map((t) => t.function.name);
    expect(names("hint")).toContain("try_interactive");
    expect(names("hint")).not.toContain("make_interactive");
    expect(names("chat")).toEqual(expect.arrayContaining(["make_interactive", "try_interactive"]));
    const page = { path: "interactive/a.html", html: "<p/>", params: {}, saved: null, interactive: true };
    const { host } = setup("x", {}, {}, { pages: { "interactive/a.html": page } });
    const t = { ...turn("hint"), limits: { draw: 1, image: 4, anim: 10 } };
    expect((await executeTool("try_interactive", { path: "interactive/a.html", steps: [{ action: "wait", ms: 1 }] }, host, t)).ok).toBe(true);
    const r = await executeTool("try_interactive", { path: "interactive/a.html", steps: [{ action: "wait", ms: 1 }] }, host, t);
    expect(r.ok).toBe(false);
    expect(r.content).toContain("試玩也算");
    expect(requiredGuides("try_interactive")).toEqual(["interactive"]);
    // 只有 try_interactive 的模式也能先讀指引（read_tool_guide 列得出來）
    const guideEnum = (mode: "chat" | "hint") =>
      (toolsForMode(mode, { interactive: true }).find((t) => t.function.name === "read_tool_guide")?.function.parameters as { properties: { names: { items: { enum: string[] } } } } | undefined)?.properties.names.items.enum;
    expect(guideEnum("hint")).toContain("interactive");
    expect(guideEnum("chat")).toContain("interactive");
    expect(guidesForTools(["try_interactive"])).toEqual(["interactive"]);
  });
});
