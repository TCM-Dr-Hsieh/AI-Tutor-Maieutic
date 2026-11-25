import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { executeTool, toolsForMode, type WhiteboardHost } from "../agent/tools";
import { MemoryStore } from "../storage/memory";
import { attemptText, capText, habits, loadProjectData, parseGoLink, progressText, projectsOverview, scoresText } from "./data";
import { guideSection, parseGuide } from "./guide";
import { mentorContext, mentorTurnContext } from "./prompt";
import { createConversation, deleteConversation, listConversations, nextConversationName, PROFILE_LIMIT, readProfile, writeProfile } from "./store";
import { fixture } from "./testFixture";
import { MENTOR_TOOL_DEFS, mentorTools, type ProfileUpdate } from "./tools";

describe("學習總導師的存取", () => {
  it("對話：預設名稱、最新的在最上面、刪除留下標記", async () => {
    const store = new MemoryStore();
    expect(nextConversationName([], new Date(2026, 10, 18, 14, 2))).toBe("對話 1 11/18 14:02");
    const c1 = await createConversation(store, undefined, new Date(2026, 10, 17, 9, 0));
    const c2 = await createConversation(store, undefined, new Date(2026, 10, 18, 9, 5));
    expect(c2.name).toBe("對話 2 11/18 09:05");
    expect((await listConversations(store)).list.map((c) => c.id)).toEqual([c2.id, c1.id]);
    await deleteConversation(store, c2.id);
    const after = await listConversations(store);
    expect(after.list.map((c) => c.id)).toEqual([c1.id]);
    // 已刪除的也算編號，避免重複
    const c3 = await createConversation(store, undefined, new Date(2026, 10, 18, 10, 0));
    expect(c3.name.startsWith("對話 3")).toBe(true);
  });

  it("學習者畫像：讀寫", async () => {
    const store = new MemoryStore();
    expect(await readProfile(store)).toBe("");
    await writeProfile(store, "- 暱稱：小明\n");
    expect((await readProfile(store)).trim()).toBe("- 暱稱：小明");
  });
});

describe("學習總導師讀取的資料（程式算好的統計）", () => {
  it("專案概況與進度：已開始、已完成、未開始的題目", async () => {
    const { store } = await fixture();
    const d = await loadProjectData(store, "p");
    const overview = projectsOverview([d], new Date(2026, 10, 18));
    expect(overview).toContain("今天：2026-11-18");
    expect(overview).toContain("國中數學（專案 id：p");
    expect(overview).toContain("教學筆記：已開始 1／4，已完成（評分過）1");
    expect(overview).toContain("經典題目：已開始 1／2，已完成 1");
    const prog = progressText(d);
    expect(prog).toContain("notes:ch01/s01｜教學筆記｜已完成（最近 8 分，評分 2 次，1 刷）");
    expect(prog).toContain("未開始的題目：p02");
    expect(prog).toContain("| 第 1 章 整數 | 2／5 | 7.5 |");
  });

  it("評分紀錄：進步、各章分數、學習習慣與每週時間", async () => {
    const { store } = await fixture();
    const d = await loadProjectData(store, "p");
    const text = scoresText(d);
    expect(text).toContain("notes:ch01/s01 1-1 正負數・教學筆記：5 → 8（+3，2 次評分，相隔 6 天）");
    expect(text).toContain("第 1 章 整數：平均 7.5（2 個 session）");
    expect(text).toContain("💡 提示 1 次");
    // 每一刷只算最近一次評分：教學筆記（自己 900、AI 100）＋題目（自己 50）→ 950／1050
    expect(text).toContain("自己寫的字數占 90%，貼上 0%");
    expect(text).toContain("共 40 分鐘");
    expect(text).toContain("11/16 那一週：40 分鐘（2 刷）");
    // 篩選節點
    expect(scoresText(d, { node: "problem:ch01/s01/p01" })).toContain("1 筆");
    expect(scoresText(d, { since: "2026-11-17" })).toContain("1 筆");
    const h = habits(d.records);
    expect(h.attempts).toBe(2);
  });

  it("讀某一刷：標出 AI 寫的行；題目不給參考答案", async () => {
    const { store } = await fixture();
    const d = await loadProjectData(store, "p");
    const notes = await attemptText(store, d, "notes:ch01/s01", undefined, false);
    expect(notes).toContain("這裡是「第 1 刷」");
    expect(notes).toContain("第 2 刷（沒寫）");
    expect(notes).toContain("2: 溫度可以是負的");
    expect(notes).toContain("3: 〔AI〕負負得正");
    expect(notes).toContain("【評分】11/16：8/10");
    expect(notes).toContain("AI 對話共 2 則，在 /chat.md");
    const full = await attemptText(store, d, "notes:ch01/s01", "第 1 刷", true);
    // 附上對話時和 chat.md 同一個格式：每則開頭「#n 學生〔模式〕（時間）」，下一行是完整的內容
    expect(full).toMatch(/#1 學生〔🎓 教我〕（[^）]+）\n教我負負得正/);
    expect(full).toMatch(/#2 家教（[^）]+）\n好的/);
    const prob = await attemptText(store, d, "problem:ch01/s01/p01", undefined, false);
    expect(prob).toContain("氣溫從 -3 度上升 5 度");
    expect(prob).not.toContain("SECRET");
    expect(await attemptText(store, d, "notes:ch09/x", undefined, false)).toMatch(/^錯誤：/);
  });

  it("工具結果超過字數上限就截斷並註明", () => {
    expect(capText("abc", 5)).toBe("abc");
    const cut = capText("x".repeat(20), 10);
    expect(cut.startsWith("x".repeat(10))).toBe(true);
    expect(cut).toContain("超過 10 字");
  });

  it("對話裡的連結", () => {
    expect(parseGoLink("#go/p/notes:ch01/s01")).toEqual({ projectId: "p", code: "notes:ch01/s01" });
    expect(parseGoLink("#go/p/problem:ch01/s01/p02")).toEqual({ projectId: "p", code: "problem:ch01/s01/p02" });
    expect(parseGoLink("#go/p/nonsense")).toBeNull();
    expect(parseGoLink("https://example.com")).toBeNull();
  });
});

describe("學習總導師的工具", () => {
  it("學習者畫像：追加、超過上限要先整理、不記個人資料", async () => {
    const store = new MemoryStore();
    const updates: ProfileUpdate[] = [];
    const tools = mentorTools({ store, guide: [], limit: 8000, onProfile: (u) => updates.push(u) });
    expect((await tools.run("update_profile", { mode: "append", text: "- 暱稱：小明，13 歲" })).ok).toBe(true);
    expect((await tools.run("update_profile", { mode: "append", text: "- 電話 0912-345-678" })).ok).toBe(false);
    const big = await tools.run("update_profile", { mode: "append", text: "x".repeat(PROFILE_LIMIT) });
    expect(big.ok).toBe(false);
    expect(big.content).toContain("summarize");
    expect((await tools.run("update_profile", { mode: "summarize", text: "y".repeat(PROFILE_LIMIT + 1) })).ok).toBe(false);
    const sum = await tools.run("update_profile", { mode: "summarize", text: "- 暱稱：小明\n- 弱點：負數" });
    expect(sum.ok).toBe(true);
    expect((await readProfile(store)).trim()).toBe("- 暱稱：小明\n- 弱點：負數");
    expect(updates.map((u) => u.mode)).toEqual(["append", "summarize"]);
  });

  it("讀取資料的工具：專案 id 錯誤時說明、結果套用字數上限", async () => {
    const { store } = await fixture();
    const tools = mentorTools({ store, guide: parseGuide("## 紅筆\n說明紅筆"), limit: 2000 });
    const bad = await tools.run("get_progress", { project_id: "nope" });
    expect(bad.ok).toBe(false);
    expect(bad.content).toContain("list_projects");
    const prog = await tools.run("get_progress", { project_id: "p" });
    expect(prog.ok).toBe(true);
    expect(prog.content.length).toBeLessThanOrEqual(2000 + 100);
    expect((await tools.run("read_guide", { section: "紅筆" })).content).toContain("說明紅筆");
    // 讀講義與各刷改用虛擬檔案系統（SPEC §12.8）；總導師自己的工具只剩統計、使用教學、畫像
    expect(MENTOR_TOOL_DEFS.map((t) => t.function.name)).toEqual(["list_projects", "get_progress", "get_scores", "read_guide", "update_profile"]);
  });

  it("agent 迴圈：總導師只有白板的基本工具加上資料工具", async () => {
    const names = toolsForMode("chat", { extra: MENTOR_TOOL_DEFS }).map((t) => t.function.name);
    expect(names).toEqual(["edit_whiteboard", "draw_figure", "view_figure", "calculate", ...MENTOR_TOOL_DEFS.map((t) => t.function.name), "read_tool_guide", "reply"]);
    expect(names).not.toContain("generate_image");
    let called = "";
    const host = {
      getMarkdown: () => "",
      extraTools: {
        defs: MENTOR_TOOL_DEFS,
        run: async (name: string) => {
          called = name;
          return { ok: true, content: "ok", summary: name };
        },
      },
    } as unknown as WhiteboardHost;
    const turn = { mode: "chat" as const, boardEdits: 0, extra: MENTOR_TOOL_DEFS };
    expect((await executeTool("list_projects", {}, host, turn)).ok).toBe(true);
    expect(called).toBe("list_projects");
    expect((await executeTool("generate_image", {}, host, turn)).ok).toBe(false);
  });
});

describe("使用教學", () => {
  const guide = parseGuide(readFileSync("docs/user-guide.md", "utf8"));
  it("依章節讀取，找不到時回傳目錄", () => {
    expect(guide.length).toBeGreaterThan(10);
    expect(guideSection(guide, "紅筆")).toContain("## 紅筆");
    expect(guideSection(guide, "1")).toContain("## 這個 App 是什麼");
    expect(guideSection(guide, "不存在的章")).toContain("目錄");
  });
  it("第一則上下文只放固定的目錄；日期、畫像字數放在每一輪的訊息", () => {
    const ctx = mentorContext({ guideToc: "1. 這個 App 是什麼" });
    expect(ctx.text).toContain("1. 這個 App 是什麼");
    expect(ctx.text).not.toContain("今天");
    const turn = mentorTurnContext({ now: new Date(2026, 10, 18), profile: "- 暱稱：小明", overview: "（概況）" });
    expect(turn).toContain("2026-11-18（星期三）");
    expect(turn).toContain(`（7／${PROFILE_LIMIT} 字）`);
    expect(turn).toContain("（概況）");
  });
});

describe("匯出總導師的對話", () => {
  it("白板寫成 note.md；完整版加上對話；空的對話不匯出", async () => {
    const { collectConversation } = await import("./export");
    const { exportMarkdown } = await import("../export/run");
    const { loadConversation, saveConversation } = await import("./store");
    const store = new MemoryStore();
    const empty = await createConversation(store, "空的");
    expect(await collectConversation(store, empty)).toEqual([]);
    const c = await createConversation(store, "國中數學 完整分析 11/18");
    const a = await loadConversation(store, c.id);
    a.markdown = "# 報告\n\n## 一、整體概況";
    a.chat.push({ id: "m", role: "user", text: "請產生報告", time: "2026-11-18T10:00:00Z" });
    await saveConversation(store, a, new Set());
    const items = await collectConversation(store, c);
    const files = new Map<string, string | Uint8Array | Blob>();
    await exportMarkdown({
      pack: { title: "學習總導師" },
      items,
      full: true,
      sink: { begin: async (n) => n, write: async (p, d) => void files.set(p, d), finish: async () => ({ location: "mem" }) },
      renderer: { svgToPng: async () => null, blockSvg: async () => null },
    });
    expect(String(files.get("國中數學 完整分析 11 18/note.md") ?? files.get(`${[...files.keys()].find((k) => k.endsWith("/note.md"))}`))).toContain("# 報告");
    expect([...files.keys()].some((k) => k.endsWith("/chat.md"))).toBe(true);
  });
});
