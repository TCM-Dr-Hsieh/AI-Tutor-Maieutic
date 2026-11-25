/**
 * 程式與 Agent 流程的第二輪複查（2026-11-25）：
 * - [P2] 「看完整詳解」的請求失敗（白板、對話都沒有詳解），獨立程度照樣扣分
 * - [P2] 完整版 Markdown 匯出：對話附件讀不到或寫不進去，警告清單是空的
 * - [P2] 一行格式壞掉的評分紀錄（例如 null）讓排序、匯出、畫面出錯
 * - [P2] 第一次寫 device.json 失敗之後，重試評分照樣失敗（快取了失敗）；評分 API 在這之前就呼叫了
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Checkpoint, EditSource, LineBlame } from "../lib/history";
import { collectAttempts, exportMarkdown, loadWarnings, skipForExport, type CollectedAttempt } from "../export/run";
import type { PackJson } from "../pack/types";
import type { ProjectIndex } from "../app/nav";
import { collectQuick } from "../quick/export";
import { createChapter, createNote, noteDir } from "../quick/store";
import { analysisMarkdown, type ExportRenderer } from "../export/markdown";
import type { ExportSink } from "../export/sinks";
import { MemoryStore } from "../storage/memory";
import { runAgentTurn } from "../agent/loop";
import type { WhiteboardHost } from "../agent/tools";
import { joinPath, readText, writeText } from "../storage/fs";
import { getDeviceId, loadRecords, resetDeviceIdCache } from "./analytics";
import { boardAtReveal, computeStats, independenceScore } from "./assess";
import { attemptDir, contentHash, createAttempt, emptyAttempt, loadAttempt, loadAttemptAt, normalizeChat, saveAttempt, saveAttemptAt } from "./attempts";
import { readSummary } from "./summary";
import { waitForSaves } from "../storage/saveQueue";
import { normalizeRecord } from "./recordFormat";
import { normalizeCoverage } from "./coverage";
import { normalizeAnnotations } from "./annotations";
import { latestDoneQuiz, normalizeQuizzes, quizForPrompt } from "./quiz";
import { interruptedMessage } from "./stopped";
import type { ChatMessage } from "./types";

const line = (text: string, source: EditSource = "typing"): LineBlame => ({ text, source }) as LineBlame;
const user = (mode: string, time: string): ChatMessage => ({ id: `u-${mode}-${time}`, role: "user", text: "", mode, time });
const reply = (time: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `a-${time}`, role: "assistant", text: "好", time, ...extra });
const cp = (seq: number, time: string, text: string): Checkpoint => ({ seq, time, source: "typing", text });

describe("[P2] 看完整詳解失敗時不算用過", () => {
  const board = [line("x + 2 = 5"), line("x = 3")];

  it("第一個請求就失敗（白板、對話都沒有詳解）：不算用過，獨立程度不扣", () => {
    const chat = [user("reveal", "2026-11-25T10:00:00Z"), interruptedMessage(new Error("HTTP 500"), [])];
    const stats = computeStats(board, chat, []);
    expect(stats.modes.reveal ?? 0).toBe(0);
    expect(independenceScore(stats, true).score).toBe(3);
    expect(boardAtReveal(chat, [cp(1, "2026-11-25T09:59:00Z", "x + 2 = 5")])).toBeNull();
  });

  it("停止或出錯時 AI 還沒有任何輸出（只有 App 自己的說明，例如摘要了較早的對話）：不算用過", () => {
    const summaryOnly = [{ kind: "observation" as const, title: "較早的 3 輪對話已併進摘要（共摘要了 3 輪）" }];
    for (const err of [new DOMException("已停止", "AbortError"), new Error("HTTP 500")]) {
      const chat = [user("reveal", "2026-11-25T10:00:00Z"), interruptedMessage(err, summaryOnly)];
      expect(computeStats(board, chat, []).modes.reveal ?? 0, err.name).toBe(0);
    }
  });

  it("AI 已經顯示過工具參數或思考（例如嚴格模式審查中就按 ⏹，詳解已經看得到）：照樣算用過", () => {
    const shown = [
      [{ kind: "tool" as const, title: "第 1 步・edit_whiteboard", detail: "## 完整詳解\nx = 3" }],
      [{ kind: "thinking" as const, title: "第 1 步・想法", detail: "答案是 x = 3" }],
    ];
    for (const trace of shown)
      for (const err of [new DOMException("已停止", "AbortError"), new Error("HTTP 500")]) {
        const chat = [user("reveal", "2026-11-25T10:00:00Z"), interruptedMessage(err, trace)];
        const stats = computeStats(board, chat, []);
        expect(stats.modes.reveal, `${trace[0].kind} ${err.name}`).toBe(1);
        expect(independenceScore(stats, true).score).toBe(0);
      }
  });

  it("停止或出錯之前已經寫上白板（有完成的步驟）：照樣算用過", () => {
    const wrote = [{ kind: "tool" as const, title: "edit_whiteboard" }, { kind: "observation" as const, title: "白板：新增 3 行" }];
    for (const err of [new DOMException("已停止", "AbortError"), new Error("HTTP 500")]) {
      const chat = [user("reveal", "2026-11-25T10:00:00Z"), interruptedMessage(err, wrote)];
      const stats = computeStats(board, chat, []);
      expect(stats.modes.reveal, err.name).toBe(1);
      expect(independenceScore(stats, true).score).toBe(0);
    }
  });

  it("第一次失敗、第二次成功：看詳解那一刻是第二次", () => {
    const chat = [
      user("reveal", "2026-11-25T10:00:00Z"),
      interruptedMessage(new Error("HTTP 500"), []),
      user("reveal", "2026-11-25T10:10:00Z"),
      reply("2026-11-25T10:11:00Z"),
    ];
    const cps = [cp(1, "2026-11-25T09:59:00Z", "x + 2 = 5"), cp(2, "2026-11-25T10:05:00Z", "x + 2 = 5\nx = 3")];
    expect(boardAtReveal(chat, cps)).toBe("x + 2 = 5\nx = 3");
    expect(computeStats(board, chat, []).modes.reveal).toBe(1);
  });

  it("其他模式也一樣：提示失敗不算用過；還沒有回覆的（例如中途關掉）照舊算", () => {
    const failed = [user("hint", "2026-11-25T10:00:00Z"), interruptedMessage(new Error("HTTP 429"), [])];
    expect(independenceScore(computeStats(board, failed, []), false).score).toBe(3);
    const noReply = [user("hint", "2026-11-25T10:00:00Z")];
    expect(independenceScore(computeStats(board, noReply, []), false).score).toBe(2);
  });
});

class MemSink implements ExportSink {
  files = new Map<string, Uint8Array | string>();
  constructor(private failOn?: (path: string) => boolean) {}
  async begin(name: string) {
    return name;
  }
  async write(p: string, d: Uint8Array | string) {
    if (this.failOn?.(p)) throw new Error("磁碟已滿");
    this.files.set(p, d);
  }
  async finish() {
    return { location: "x" };
  }
}
const renderer: ExportRenderer = { svgToPng: async () => new TextEncoder().encode("PNG"), blockSvg: async () => null };

describe("[P2] 完整版匯出缺附件時要列出來", () => {
  const item = (store: MemoryStore): CollectedAttempt => {
    const attempt = emptyAttempt("a1");
    attempt.chat = [
      {
        id: "m1",
        role: "user",
        text: "看這兩份",
        time: "2026-11-25T10:00:00Z",
        attachments: [
          { id: "f1", name: "講義.txt", kind: "text", mime: "text/plain", size: 3, path: "attachments/f1.txt" },
          { id: "f2", name: "不見了.txt", kind: "text", mime: "text/plain", size: 3, path: "attachments/f2.txt" },
        ],
      },
    ];
    return {
      unit: { session: { kind: "notes", node: "ch1" }, dirs: ["ch1"], crumbs: ["ch1"] },
      meta: { id: "a1", name: "第 1 刷", createdAt: "" },
      attempt,
      records: [],
      readFile: (rel) => store.readBytes(joinPath("s", rel)),
    };
  };

  it("附件讀不到（不見了）：完成時的警告列出來", async () => {
    const store = new MemoryStore();
    await writeText(store, "s/attachments/f1.txt", "abc");
    const r = await exportMarkdown({ pack: { title: "包" }, items: [item(store)], full: true, sink: new MemSink(), renderer });
    expect(r.warnings.join("\n")).toMatch(/對話附件 不見了\.txt 沒有匯出/);
    expect(r.warnings.join("\n")).not.toContain("講義.txt");
  });

  it("附件寫不進去（例如磁碟滿了）：完成時的警告列出來", async () => {
    const store = new MemoryStore();
    await writeText(store, "s/attachments/f1.txt", "abc");
    await writeText(store, "s/attachments/f2.txt", "def");
    const sink = new MemSink((p) => p.endsWith("appendix/講義.txt"));
    const r = await exportMarkdown({ pack: { title: "包" }, items: [item(store)], full: true, sink, renderer });
    expect(r.warnings.join("\n")).toMatch(/對話附件 講義\.txt 沒有匯出（磁碟已滿/);
    expect([...sink.files.keys()].some((k) => k.endsWith("appendix/不見了.txt"))).toBe(true);
  });
});

describe("[P2] 格式壞掉的評分紀錄", () => {
  const good = { id: "r1", deviceId: "d", projectId: "p", packVersion: "1", nodePath: "ch1", sessionKind: "notes", attemptId: "a1", attemptName: "第 1 刷", time: "2026-11-25T10:00:00Z", rubric: "notes-v1", score: 8, breakdown: [], strengths: [], weaknesses: [], suggestions: [], stats: {}, model: "m", checkpointSeq: 1 };

  it("null、陣列、字串、缺欄位的行略過；正常的照樣讀得到、排得了序", async () => {
    const store = new MemoryStore();
    const lines = ["null", JSON.stringify(good), "[]", '"x"', JSON.stringify({ ...good, id: "r0", time: 5 }), JSON.stringify({ ...good, id: "r2", score: "九" }), JSON.stringify({ ...good, id: "r3", breakdown: null }), JSON.stringify({ ...good, id: "r4", time: "2026-11-24T10:00:00Z" })];
    await writeText(store, "projects/p/analytics/d.jsonl", `${lines.join("\n")}\n`);
    const recs = await loadRecords(store, "p");
    expect(recs.map((r) => r.id)).toEqual(["r4", "r1"]);
  });

  it("檔案只有一行 null：讀出來是空的（畫面不會拿到 null）", async () => {
    const store = new MemoryStore();
    await writeText(store, "projects/p/analytics/d.jsonl", "null\n");
    expect(await loadRecords(store, "p")).toEqual([]);
  });
});

describe("[P2] device.json 第一次寫不進去", () => {
  afterEach(() => resetDeviceIdCache());

  it("儲存恢復之後再試就成功（不快取失敗的結果）", async () => {
    resetDeviceIdCache();
    const store = new MemoryStore();
    const write = store.writeBytes.bind(store);
    let broken = true;
    store.writeBytes = async (p, d) => {
      if (broken && p === "device.json") throw new Error("寫入失敗");
      return write(p, d);
    };
    await expect(getDeviceId(store)).rejects.toThrow("寫入失敗");
    broken = false;
    const id = await getDeviceId(store);
    expect(id).toMatch(/^dev-/);
    expect(await getDeviceId(store)).toBe(id);
  });
});

describe("第三輪：步驟用完了、評分細項的欄位", () => {
  afterEach(() => vi.unstubAllGlobals());

  const run = (protocol: "native" | "json") =>
    runAgentTurn({ llm: { apiKey: "k", baseUrl: "https://example.invalid/v1" }, model: "m", protocol, maxSteps: 3, context: { system: "s", text: "題目", ack: "ok", images: [] }, history: [], mode: "reveal", userText: "我想看完整詳解", timeline: "", host: { getMarkdown: () => "", getLineSources: () => [] } as unknown as WhiteboardHost });

  it("模型一直沒有呼叫工具也沒有文字：回覆是 App 的「步驟用完了」，標成 exhausted（原生工具與 JSON 協定）", async () => {
    for (const [protocol, content] of [["native", ""], ["json", "不是 JSON"]] as const) {
      vi.stubGlobal("fetch", vi.fn(async (url: string) => (String(url).endsWith("/models") ? Response.json({ data: [] }) : Response.json({ choices: [{ message: { content } }] }))));
      const res = await run(protocol);
      expect(res.reply, protocol).toContain("步驟用完了");
      expect(res.exhausted, protocol).toBe(true);
      expect(res.trace.some((x) => x.kind === "tool" || x.kind === "thinking"), protocol).toBe(false);
    }
  });

  it("模型正常回覆：不是 exhausted", async () => {
    const call = { id: "c1", type: "function", function: { name: "reply", arguments: JSON.stringify({ message: "詳解如下" }) } };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (String(url).endsWith("/models") ? Response.json({ data: [] }) : Response.json({ choices: [{ message: { content: null, tool_calls: [call] } }] }))));
    const res = await run("native");
    expect(res.reply).toBe("詳解如下");
    expect(res.exhausted).toBeFalsy();
  });

  it("「看完整詳解」只得到「步驟用完了」、AI 沒有任何輸出：不算用過；有工具呼叫的照算", () => {
    const board = [line("x = 3")];
    const empty = [user("reveal", "2026-11-25T10:00:00Z"), reply("2026-11-25T10:01:00Z", { text: "（這一輪的步驟用完了…）", exhausted: true, trace: [] })];
    expect(independenceScore(computeStats(board, empty, []), true).score).toBe(3);
    expect(boardAtReveal(empty, [])).toBeNull();
    const shown = [user("reveal", "2026-11-25T10:00:00Z"), reply("2026-11-25T10:01:00Z", { text: "（這一輪的步驟用完了…）", exhausted: true, trace: [{ kind: "tool", title: "第 1 步・edit_whiteboard", detail: "## 完整詳解" }] })];
    expect(independenceScore(computeStats(board, shown, []), true).score).toBe(0);
  });

  const good = { id: "r1", deviceId: "d", projectId: "p", packVersion: "1", nodePath: "ch1", sessionKind: "notes", attemptId: "a1", attemptName: "第 1 刷", time: "2026-11-25T10:00:00Z", rubric: "notes-v1", score: 8, strengths: [], weaknesses: [], suggestions: [], stats: {}, model: "m", checkpointSeq: 1 };

  it("細項的 note、lines 格式不對（note: 5、lines: \"1\"）：讀的時候整理好，完整版匯出照樣寫完 analysis.md", async () => {
    const store = new MemoryStore();
    const items = [
      { ...good, id: "r1", breakdown: [{ key: "correctness", label: "正確性", score: 2, max: 3, by: "llm", note: 5, lines: "1" }] },
      { ...good, id: "r2", time: "2026-11-25T11:00:00Z", breakdown: [{ key: "clarity", label: "清晰度", score: 1, max: 2, by: "llm", note: "好", lines: [2, "3", -1, 1.5, "x"] }] },
    ];
    await writeText(store, "projects/p/analytics/d.jsonl", `${items.map((r) => JSON.stringify(r)).join("\n")}\n`);
    const recs = await loadRecords(store, "p");
    expect(recs.map((r) => r.breakdown[0].note)).toEqual([undefined, "好"]);
    expect(recs.map((r) => r.breakdown[0].lines)).toEqual([undefined, [2]]);
    expect(() => analysisMarkdown("第 1 刷", recs)).not.toThrow();
    const attempt = emptyAttempt("a1");
    const sink = new MemSink();
    await exportMarkdown({ pack: { title: "包" }, items: [{ unit: { session: { kind: "notes", node: "ch1" }, dirs: ["ch1"], crumbs: ["ch1"] }, meta: { id: "a1", name: "第 1 刷", createdAt: "" }, attempt, records: recs }], full: true, sink, renderer });
    expect(String(sink.files.get("ch1/第 1 刷/analysis.md"))).toContain("| 清晰度 | 1／2 | AI | 好（第 2 行） |");
  });
});

describe("第四輪：對話裡的評分卡格式壞掉", () => {
  const rec = { id: "r1", deviceId: "d", projectId: "p", packVersion: "1", nodePath: "ch1", sessionKind: "notes", attemptId: "a1", attemptName: "第 1 刷", time: "2026-11-25T10:00:00Z", rubric: "notes-v1", score: 8, strengths: [], weaknesses: [], suggestions: [], stats: {}, model: "m", checkpointSeq: 1 };

  it("chat.json 裡評分卡的細項 lines: \"1\"、note: 5：讀進來時整理好；整筆壞掉的評分卡拿掉、訊息留著", async () => {
    const store = new MemoryStore();
    const dir = "s";
    await saveAttemptAt(store, dir, emptyAttempt("a1"), new Set());
    const chat = [
      { id: "m1", role: "user", text: "評分", mode: "assess", time: "2026-11-25T10:00:00Z" },
      { id: "m2", role: "assistant", text: "8 分", time: "2026-11-25T10:01:00Z", assessment: { ...rec, breakdown: [{ key: "correctness", label: "正確性", score: 2, max: 3, by: "llm", note: 5, lines: "1" }] } },
      { id: "m3", role: "assistant", text: "壞掉的卡", time: "2026-11-25T10:02:00Z", assessment: null },
      { id: "m4", role: "assistant", text: "也壞掉", time: "2026-11-25T10:03:00Z", assessment: { ...rec, breakdown: "x" } },
    ];
    await writeText(store, `${dir}/chat.json`, JSON.stringify(chat));
    const a = await loadAttemptAt(store, dir, "a1");
    expect(a.chat.map((m) => m.text)).toEqual(["評分", "8 分", "壞掉的卡", "也壞掉"]);
    expect(a.chat[1].assessment!.breakdown[0]).toEqual({ key: "correctness", label: "正確性", score: 2, max: 3, by: "llm" });
    expect("assessment" in a.chat[2]).toBe(false);
    expect("assessment" in a.chat[3]).toBe(false);
  });

  it("chat.json 不是陣列、裡面有不是物件的項目：當成空的／略過", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    await writeText(store, "s/chat.json", JSON.stringify({ oops: true }));
    expect((await loadAttemptAt(store, "s", "a1")).chat).toEqual([]);
    await writeText(store, "s/chat.json", JSON.stringify([null, 3, { id: "m1", role: "user", text: "嗨", time: "" }]));
    expect((await loadAttemptAt(store, "s", "a1")).chat.map((m) => m.id)).toEqual(["m1"]);
  });

  it("上一次存檔沒做完、照交易紀錄（saving.json）讀的對話：評分卡也整理好", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    const bad = { id: "m2", role: "assistant", text: "8 分", time: "", assessment: { ...rec, breakdown: [{ key: "k", label: "正確性", score: 2, max: 3, by: "llm", lines: "1" }] } };
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "", checkpoints: [], chat: [bad], annotations: null, coverage: null, quizzes: [] } }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.rev).toBe(99);
    expect(a.chat[0].assessment!.breakdown[0].lines).toBeUndefined();
  });

  it("訊息其他欄位格式不對：補上或拿掉，不讓筆記打不開", () => {
    const r = normalizeChat([
      { id: "a", role: "bot", text: "角色不對", time: "" },
      { role: "assistant", text: null, time: 5, mode: 3, trace: "x", outputs: "a.png", actions: [1, "改了白板"], attachments: [null, { id: "f", name: "a.txt" }], redPen: { items: "x" }, quiz: "x", review: 3 },
      { id: "c", role: "user", text: 5, time: "" },
    ]);
    expect(r.changed).toBe(true);
    expect(r.chat).toHaveLength(2);
    const [m, u] = r.chat;
    expect(typeof m.id).toBe("string");
    expect(m.text).toBe("");
    expect(m.time).toBe("");
    expect(m.actions).toEqual(["改了白板"]);
    expect(m.attachments).toEqual([{ id: "f", name: "a.txt" }]);
    for (const key of ["mode", "trace", "outputs", "redPen", "quiz", "review"]) expect(key in m, key).toBe(false);
    expect(u.text).toBe("5");
  });

  it("App 自己寫的對話（含評分卡的 lines: []）：沒有丟掉任何東西，不備份、不提示", () => {
    const appChat = [
      { id: "m1", role: "user", text: "評分", mode: "assess", time: "t" },
      { id: "m2", role: "assistant", text: "8 分", time: "t", trace: [{ kind: "tool", title: "x" }], actions: ["a"], assessment: { ...rec, breakdown: [{ key: "k", label: "正確性", score: 2, max: 3, by: "llm", note: "", lines: [] }] } },
    ];
    expect(normalizeChat(appChat).changed).toBe(false);
    expect(normalizeChat(undefined)).toEqual({ chat: [], changed: false });
    // 只補上 id、time，數字的 text 轉成文字（沒有丟掉東西）
    const filled = normalizeChat([{ role: "user", text: 5 }]);
    expect(filled.changed).toBe(false);
    expect(filled.chat[0].time).toBe("");
    expect(filled.chat[0].text).toBe("5");
    // text 是物件、time 是數字：原本的內容會不見，算丟掉（先備份）
    expect(normalizeChat([{ id: "a", role: "user", text: { content: "重要的話" }, time: "" }]).changed).toBe(true);
    expect(normalizeChat([{ id: "a", role: "user", text: "x", time: 1764064800000 }]).changed).toBe(true);
  });

  it("丟掉內容之前先備份原檔、提示（chat.json 與交易紀錄）", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    const broken = JSON.stringify({ messages: [{ id: "m1", role: "user", text: "很重要的對話", time: "" }] });
    await writeText(store, "s/chat.json", broken);
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.chat).toEqual([]);
    const name = /已經備份成 (chat\.json\.corrupt-[\w]+)/.exec(a.loadNotices?.join(" ") ?? "")?.[1];
    expect(name).toBeDefined();
    expect(await readText(store, `s/${name}`)).toBe(broken);
    // 交易紀錄
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "", checkpoints: [], chat: [{ id: "ok", role: "user", text: "新的對話", time: "" }, { id: "x", role: "bot", text: "", time: "" }], annotations: null, coverage: null, quizzes: [] } }));
    const b = await loadAttemptAt(store, "s", "a1");
    expect(b.chat.map((m) => m.text)).toEqual(["新的對話"]);
    // 交易紀錄與下一次存檔會覆蓋的 chat.json 都先備份
    expect(b.loadNotices?.join(" ")).toMatch(/saving\.json 裡，對話有些內容的格式不對，已經備份成 saving\.json\.corrupt-\w+、chat\.json\.corrupt-\w+；/);
    // 正常的對話：沒有提示
    const store2 = new MemoryStore();
    await saveAttemptAt(store2, "s", { ...emptyAttempt("a1"), chat: [{ id: "m1", role: "user", text: "嗨", time: "t" }] }, new Set());
    expect((await loadAttemptAt(store2, "s", "a1")).loadNotices).toBeUndefined();
  });
});

describe("第五輪：交易紀錄的對話壞掉、評分卡的內容被拿掉", () => {
  const rec = { id: "r1", deviceId: "d", projectId: "p", packVersion: "1", nodePath: "ch1", sessionKind: "notes", attemptId: "a1", attemptName: "第 1 刷", time: "2026-11-25T10:00:00Z", rubric: "notes-v1", score: 8, strengths: [], weaknesses: [], suggestions: [], stats: {}, model: "m", checkpointSeq: 1 };

  it("較新的交易紀錄只有對話壞掉（chat 是物件）：照樣用它的白板，對話先備份、提示", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板" }, new Set());
    const journal = JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: [], chat: { oops: true }, annotations: null, coverage: null, quizzes: [] } });
    await writeText(store, "s/saving.json", journal);
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.markdown).toBe("新版白板");
    expect(a.rev).toBe(99);
    expect(a.chat).toEqual([]);
    const name = /已經備份成 (saving\.json\.corrupt-\w+)/.exec(a.loadNotices?.join(" ") ?? "")?.[1];
    expect(name).toBeDefined();
    expect(await readText(store, `s/${name}`)).toBe(journal);
  });

  it("評分卡的細項有實質內容被拿掉（note 是物件）：算丟掉，先備份、提示；App 自己寫的卡不算", async () => {
    const lost: string[] = [];
    const card = (b: Record<string, unknown>, extra: Record<string, unknown> = {}) => normalizeRecord({ ...rec, ...extra, breakdown: [{ key: "k", label: "正確性", score: 2, max: 3, by: "llm", ...b }] }, () => lost.push("x"));
    card({ note: "", lines: [] });
    card({ note: "好", lines: [1, 2] });
    card({ key: "autonomy", by: "program", note: "自己寫的" });
    expect(lost).toEqual([]);
    for (const [b, extra] of [
      [{ note: { text: "重要評語" } }, {}],
      [{ lines: "1" }, {}],
      [{ lines: [1, "2"] }, {}],
      [{ score: "二" }, {}],
      [{ by: "人" }, {}],
      [{}, { strengths: ["好", 3] }],
      [{}, { weaknesses: "要加強" }],
      [{}, { model: 5 }],
      [{}, { stats: [] }],
      [{}, { checkpointSeq: "3" }],
    ] as Array<[Record<string, unknown>, Record<string, unknown>]>) {
      lost.length = 0;
      card(b, extra);
      expect(lost.length, JSON.stringify([b, extra])).toBeGreaterThan(0);
    }
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    const chat = [{ id: "m2", role: "assistant", text: "8 分", time: "", assessment: { ...rec, breakdown: [{ key: "k", label: "正確性", score: 2, max: 3, by: "llm", note: { text: "重要評語" } }] } }];
    await writeText(store, "s/chat.json", JSON.stringify(chat));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.chat[0].assessment).toBeDefined();
    expect(a.loadNotices?.join(" ")).toMatch(/已經備份成 chat\.json\.corrupt-/);
  });

  it("附件沒有 id 或名稱（名稱是數字）：拿掉並算丟掉", () => {
    const r = normalizeChat([{ id: "m1", role: "user", text: "看附件", time: "", attachments: [{ id: "a1" }, { id: "a2", name: 5 }, { id: "a3", name: "講義.pdf", kind: "pdf" }] }]);
    expect(r.changed).toBe(true);
    expect(r.chat[0].attachments).toEqual([{ id: "a3", name: "講義.pdf", kind: "pdf" }]);
  });

  it("交易紀錄沒有對話（chat 不見了）：先備份 saving.json、提示，對話改用 chat.json 的", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板", chat: [{ id: "m1", role: "user", text: "原本的對話", time: "t" }] }, new Set());
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: [], annotations: null, coverage: null, quizzes: [] } }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.markdown).toBe("新版白板");
    expect(a.chat.map((m) => m.text)).toEqual(["原本的對話"]);
    expect(a.loadNotices?.join(" ")).toMatch(/saving\.json.*沒有對話.*已經備份成 saving\.json\.corrupt-/);
  });

  it("交易紀錄的 chat 是物件（整份對話都不能用）：和沒有對話一樣，對話改用 chat.json 的，存檔後原本的對話還在", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板", chat: [{ id: "m1", role: "user", text: "原本的對話", time: "t" }] }, new Set());
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: [], chat: { oops: true }, annotations: null, coverage: null, quizzes: [] } }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.markdown).toBe("新版白板");
    expect(a.chat.map((m) => m.text)).toEqual(["原本的對話"]);
    expect(a.loadNotices?.join(" ")).toMatch(/saving\.json.*對話.*已經備份成 saving\.json\.corrupt-.*對話先用 chat\.json 的/);
    // 再存一次：原本的對話照樣在
    await saveAttemptAt(store, "s", { ...a, markdown: "又改了" }, new Set());
    expect((await loadAttemptAt(store, "s", "a1")).chat.map((m) => m.text)).toEqual(["原本的對話"]);
  });
});

describe("第七輪：交易紀錄的對話每一項都壞掉；紅筆、涵蓋度、口試丟掉內容時先備份", () => {
  const mark = { id: "k1", type: "cross", severity: "minor", quote: "x", line: 1, comment: "c", suggestion: null, by: "agent", runId: "r", createdAt: "t", status: "active" };
  const quiz = { id: "q1", status: "finished", questions: [] };
  const coverage = { items: [], boardHash: "h" };

  it("交易紀錄的對話是陣列、但每一項都壞掉：和不是陣列一樣，對話改用 chat.json 的", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), chat: [{ id: "m1", role: "user", text: "原本的對話", time: "t" }] }, new Set());
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: [], chat: [null, "x", 1], annotations: null, coverage: null, quizzes: [] } }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.markdown).toBe("新版白板");
    expect(a.chat.map((m) => m.text)).toEqual(["原本的對話"]);
    expect(a.loadNotices?.join(" ")).toMatch(/對話的格式不對，已經備份成 saving\.json\.corrupt-\w+；對話先用 chat\.json 的/);
  });

  it("App 自己存的紅筆、涵蓋度、口試：沒有提示", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), annotations: { version: 1, marks: [mark], runs: [] } as never, coverage: coverage as never, quizzes: [quiz] as never }, new Set());
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.annotations.marks).toHaveLength(1);
    expect(a.quizzes).toHaveLength(1);
    expect(a.coverage).not.toBeNull();
    expect(a.loadNotices).toBeUndefined();
  });

  it("annotations.json、quizzes.json、coverage.json 格式不對、拿掉了內容：先備份那個檔、提示", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    await writeText(store, "s/annotations.json", JSON.stringify({ version: 1, marks: [mark, { type: "cross" }], runs: [] }));
    await writeText(store, "s/quizzes.json", JSON.stringify([quiz, null]));
    await writeText(store, "s/coverage.json", JSON.stringify({ items: "x", boardHash: "h" }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.annotations.marks).toHaveLength(1);
    expect(a.quizzes).toHaveLength(1);
    expect(a.coverage).toBeNull();
    const n = a.loadNotices?.join(" ") ?? "";
    expect(n).toMatch(/annotations\.json 裡，紅筆有些內容的格式不對，已經備份成 annotations\.json\.corrupt-/);
    expect(n).toMatch(/quizzes\.json 裡，口試紀錄有些內容的格式不對，已經備份成 quizzes\.json\.corrupt-/);
    expect(n).toMatch(/coverage\.json 裡，涵蓋度有些內容的格式不對，已經備份成 coverage\.json\.corrupt-/);
  });

  it("交易紀錄裡的紅筆、口試、涵蓋度格式不對：備份交易紀錄，也備份下一次存檔會覆蓋的那個檔", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), annotations: { version: 1, marks: [mark], runs: [] } as never, coverage: coverage as never, quizzes: [quiz] as never }, new Set());
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: [], chat: [], annotations: { marks: "x" }, coverage: { items: 3 }, quizzes: [null] } }));
    const a = await loadAttemptAt(store, "s", "a1");
    const n = a.loadNotices?.join(" ") ?? "";
    expect(n).toMatch(/saving\.json 裡，紅筆有些內容的格式不對，已經備份成 saving\.json\.corrupt-\w+、annotations\.json\.corrupt-\w+；/);
    expect(n).toMatch(/saving\.json 裡，涵蓋度有些內容的格式不對，已經備份成 saving\.json\.corrupt-\w+、coverage\.json\.corrupt-\w+；/);
    expect(n).toMatch(/saving\.json 裡，口試紀錄有些內容的格式不對，已經備份成 saving\.json\.corrupt-\w+、quizzes\.json\.corrupt-\w+；/);
  });

  it("交易紀錄裡的 annotations 是 null（App 存的沒有紅筆時不會這樣，但舊的測試資料有）：不算丟掉", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: [], chat: [], annotations: null, coverage: null, quizzes: [] } }));
    expect((await loadAttemptAt(store, "s", "a1")).loadNotices).toBeUndefined();
  });
});

describe("第七輪：白板的修改紀錄（history.json）格式不對", () => {
  const cp = { seq: 1, time: "2026-11-25T10:00:00Z", source: "typing", text: "白板" };

  it("不是陣列（{}）：從空的開始，先備份、提示；有不是物件、沒有文字的項目：拿掉那些", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "白板" }, new Set());
    await writeText(store, "s/history.json", "{}");
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.checkpoints).toEqual([]);
    expect(a.loadNotices?.join(" ")).toMatch(/history\.json 裡，白板的修改紀錄有些內容的格式不對，已經備份成 history\.json\.corrupt-/);
    await writeText(store, "s/history.json", JSON.stringify([cp, null, { seq: 2 }]));
    const b = await loadAttemptAt(store, "s", "a1");
    expect(b.checkpoints).toEqual([cp]);
    expect(b.loadNotices?.join(" ")).toMatch(/history\.json\.corrupt-/);
  });

  it("App 自己存的修改紀錄：沒有提示；交易紀錄裡的格式不對：兩個檔都備份", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "白板", checkpoints: [cp] as never }, new Set());
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.checkpoints).toHaveLength(1);
    expect(a.loadNotices).toBeUndefined();
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: [cp, "x"], chat: [], annotations: null, coverage: null, quizzes: [] } }));
    const b = await loadAttemptAt(store, "s", "a1");
    expect(b.checkpoints).toEqual([cp]);
    expect(b.loadNotices?.join(" ")).toMatch(/saving\.json 裡，白板的修改紀錄有些內容的格式不對，已經備份成 saving\.json\.corrupt-\w+、history\.json\.corrupt-\w+；/);
  });
});

describe("第八輪：交易紀錄的修改紀錄壞掉、涵蓋度有 null 項目", () => {
  const cp = { seq: 1, time: "2026-11-25T10:00:00Z", source: "typing", text: "舊白板" };

  it("交易紀錄的 checkpoints 是物件：照樣用新版白板，修改紀錄改用 history.json 的，先備份、提示", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板", checkpoints: [cp] as never }, new Set());
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: { oops: true }, chat: [], annotations: null, coverage: null, quizzes: [] } }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.markdown).toBe("新版白板");
    expect(a.rev).toBe(99);
    expect(a.checkpoints).toEqual([cp]);
    expect(a.loadNotices?.join(" ")).toMatch(/saving\.json）裡白板的修改紀錄的格式不對，已經備份成 saving\.json\.corrupt-\w+；修改紀錄先用 history\.json 的/);
    // 再存一次：新版白板留著
    await saveAttemptAt(store, "s", { ...a, markdown: "新版白板，又改了" }, new Set());
    expect((await loadAttemptAt(store, "s", "a1")).markdown).toBe("新版白板，又改了");
  });

  it("交易紀錄的 checkpoints 是陣列、但一筆都不剩（每一筆都壞掉）：和不是陣列一樣，改用 history.json 的", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板", checkpoints: [cp] as never }, new Set());
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "新版白板", checkpoints: [null, "x"], chat: [], annotations: null, coverage: null, quizzes: [] } }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.markdown).toBe("新版白板");
    expect(a.checkpoints).toEqual([cp]);
    expect(a.loadNotices?.join(" ")).toMatch(/修改紀錄先用 history\.json 的/);
  });

  it("涵蓋度的項目有 null、不是物件、少了文字或等級：整份不用（有學習目標時比對也不出錯）", () => {
    const item = { objective: "解釋細胞膜", level: "full", aiTaught: false, lines: [1], missing: "" };
    const ok = { version: 1, time: "t", trigger: "button", boardHash: "h", items: [item] };
    expect(normalizeCoverage(ok, ["解釋細胞膜"])).not.toBeNull();
    for (const items of [[null], ["x"], [{ ...item, objective: 3 }], [{ ...item, level: "很好" }], [{ ...item, lines: "1" }]]) {
      expect(normalizeCoverage({ ...ok, items }), JSON.stringify(items)).toBeNull();
      expect(() => normalizeCoverage({ ...ok, items }, ["解釋細胞膜"])).not.toThrow();
    }
  });

  it("coverage.json、交易紀錄的涵蓋度有 null 項目：讀進來是 null，先備份、提示", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    await writeText(store, "s/coverage.json", JSON.stringify({ version: 1, time: "t", trigger: "button", boardHash: "h", items: [null] }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.coverage).toBeNull();
    expect(a.loadNotices?.join(" ")).toMatch(/coverage\.json 裡，涵蓋度有些內容的格式不對，已經備份成 coverage\.json\.corrupt-/);
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "", checkpoints: [], chat: [], annotations: null, coverage: { boardHash: "h", items: [null] }, quizzes: [] } }));
    const b = await loadAttemptAt(store, "s", "a1");
    expect(b.coverage).toBeNull();
    expect(b.loadNotices?.join(" ")).toMatch(/saving\.json 裡，涵蓋度有些內容的格式不對/);
  });
});

describe("第七輪（subagent）：口試紀錄裡的題目是 null", () => {
  it("有一題是 null 的口試整筆拿掉，先備份、提示；之後算最近的口試不會出錯", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    const good = { id: "q1", status: "finished", questions: [{ n: 1, objective: 1, question: "Q", answer: "A", result: "correct" }] };
    await writeText(store, "s/quizzes.json", JSON.stringify([good, { id: "q2", status: "finished", questions: [null] }]));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.quizzes.map((q) => q.id)).toEqual(["q1"]);
    expect(a.loadNotices?.join(" ")).toMatch(/quizzes\.json 裡，口試紀錄有些內容的格式不對，已經備份成 quizzes\.json\.corrupt-/);
    expect(() => latestDoneQuiz(a.quizzes)).not.toThrow();
  });
});

describe("第八輪：交易紀錄本身壞掉、已完成口試的欄位壞掉", () => {
  it("交易紀錄壞掉（版本號是字串、JSON 沒有結尾）：先備份、提示，先用上一次存好的內容", async () => {
    for (const broken of [JSON.stringify({ rev: "99", attempt: { markdown: "新版白板", checkpoints: [], chat: [] } }), '{"rev": 99, "attempt": {"markdown": "新版白板"']) {
      const store = new MemoryStore();
      await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板" }, new Set());
      await writeText(store, "s/saving.json", broken);
      const a = await loadAttemptAt(store, "s", "a1");
      expect(a.markdown).toBe("舊白板");
      const name = /上一次沒存完的內容（saving\.json）壞掉了[^；]*已經備份成 (saving\.json\.corrupt-\w+)/.exec(a.loadNotices?.join(" ") ?? "")?.[1];
      expect(name, broken.slice(0, 20)).toBeDefined();
      expect(await readText(store, `s/${name}`)).toBe(broken);
    }
  });

  it("比較舊的交易紀錄（存好之後沒刪掉）：照舊不用、不提示", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "白板" }, new Set());
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 0, attempt: { markdown: "更舊的", checkpoints: [], chat: [] } }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.markdown).toBe("白板");
    expect(a.loadNotices).toBeUndefined();
  });

  const q = (extra: Record<string, unknown> = {}, question: Record<string, unknown> = {}) => ({
    id: "q1",
    startedAt: "t",
    status: "finished",
    model: "m",
    questions: [{ n: 1, objective: 1, question: "什麼是細胞膜？", answer: "控制物質進出", result: "correct", feedback: "好", ...question }],
    summary: { text: "不錯", weak: [] },
    ...extra,
  });

  it("已完成口試的欄位壞掉（摘要少了 weak、答案是數字、結果不對）：整筆拿掉；App 自己存的照用", () => {
    expect(normalizeQuizzes([q()])).toHaveLength(1);
    expect(normalizeQuizzes([q({ summary: undefined }, { answer: undefined, result: undefined, feedback: undefined })])).toHaveLength(1);
    // 題目沒有對應的學習目標（objective: null）是 App 會寫的
    expect(normalizeQuizzes([q({}, { objective: null })])).toHaveLength(1);
    for (const [extra, question] of [
      [{ summary: { text: "不錯" } }, {}],
      [{ summary: "不錯" }, {}],
      [{}, { answer: 42 }],
      [{}, { result: "對" }],
      [{}, { question: null }],
      [{}, { feedback: 3 }],
      [{}, { n: "1" }],
      [{ status: "done" }, {}],
    ] as Array<[Record<string, unknown>, Record<string, unknown>]>) {
      const out = normalizeQuizzes([q(extra, question)]);
      expect(out, JSON.stringify([extra, question])).toHaveLength(0);
    }
  });

  it("quizzes.json、交易紀錄裡的口試壞掉：先備份、提示；之後整理口試上下文不會出錯", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    await writeText(store, "s/quizzes.json", JSON.stringify([q({ summary: { text: "不錯" } })]));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.quizzes).toEqual([]);
    expect(a.loadNotices?.join(" ")).toMatch(/quizzes\.json 裡，口試紀錄有些內容的格式不對/);
    await writeText(store, "s/saving.json", JSON.stringify({ rev: 99, attempt: { markdown: "", checkpoints: [], chat: [], annotations: null, coverage: null, quizzes: [q({}, { answer: 42 })] } }));
    const b = await loadAttemptAt(store, "s", "a1");
    expect(b.quizzes).toEqual([]);
    const last = latestDoneQuiz(b.quizzes);
    expect(() => last && quizForPrompt(last, ["解釋細胞膜"])).not.toThrow();
  });
});

describe("第八輪（subagent）：meta.json 的版本號不是整數", () => {
  it("版本號是字串：先備份、提示，當成不知道版本；存檔後版本號是整數，不會接成字串", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "白板" }, new Set());
    await writeText(store, "s/meta.json", JSON.stringify({ rev: "5", updatedAt: "t" }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.markdown).toBe("白板");
    expect(a.rev).toBe(0);
    expect(a.revUnknown).toBe(true);
    expect(a.loadNotices?.join(" ")).toMatch(/meta\.json 裡版本號的格式不對，已經備份成 meta\.json\.corrupt-/);
    const rev = await saveAttemptAt(store, "s", { ...a, markdown: "又改了" }, new Set());
    expect(rev).toBe(1);
    const b = await loadAttemptAt(store, "s", "a1");
    expect(b.rev).toBe(1);
    expect(b.markdown).toBe("又改了");
    expect(b.loadNotices).toBeUndefined();
  });
});

describe("第九輪：空白的備份、匯出時的提示", () => {
  const broken = JSON.stringify({ rev: "99", attempt: { markdown: "新版白板", checkpoints: [], chat: [] } });

  it("備份檔已經在、但內容是空的（上次寫到一半）：重新備份，內容和原檔一樣", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板" }, new Set());
    await writeText(store, "s/saving.json", broken);
    const first = await loadAttemptAt(store, "s", "a1");
    const name = /已經備份成 (saving\.json\.corrupt-\w+)/.exec(first.loadNotices?.join(" ") ?? "")?.[1];
    expect(name).toBeDefined();
    // 模擬寫到一半：備份檔只剩 0 位元組
    await store.writeBytes(`s/${name}`, new Uint8Array());
    const again = await loadAttemptAt(store, "s", "a1");
    expect(again.loadNotices?.join(" ")).toContain(name!);
    expect(await readText(store, `s/${name}`)).toBe(broken);
  });

  it("完整版 Markdown 匯出：讀檔時的提示（例如交易紀錄壞掉、先用上一次存好的內容）列在完成畫面的警告裡", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板" }, new Set());
    await writeText(store, "s/saving.json", broken);
    const attempt = await loadAttemptAt(store, "s", "a1");
    const item: CollectedAttempt = { unit: { session: { kind: "notes", node: "ch1" }, dirs: ["ch1"], crumbs: ["第 1 章"] }, meta: { id: "a1", name: "第 1 刷", createdAt: "" }, attempt, records: [], readFile: (rel) => store.readBytes(joinPath("s", rel)) };
    for (const full of [true, false]) {
      const r = await exportMarkdown({ pack: { title: "包" }, items: [item], full, sink: new MemSink(), renderer });
      expect(r.warnings.join("\n"), String(full)).toMatch(/ch1\/第 1 刷：這一刷上一次沒存完的內容（saving\.json）壞掉了.*先用上一次存好的內容/);
    }
    // PDF 匯出用的同一份清單
    expect(loadWarnings([item])).toEqual([expect.stringMatching(/^第 1 章 › 第 1 刷：這一刷上一次沒存完的內容（saving\.json）壞掉了/)]);
  });
});

describe("第九輪（subagent）：讀不到的舊備份、摘要的空備份", () => {
  it("已經有的備份讀不到（例如被鎖住）：照樣打得開，重新寫一份", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", { ...emptyAttempt("a1"), markdown: "舊白板" }, new Set());
    const broken = '{"rev": 99, "attempt"';
    await writeText(store, "s/saving.json", broken);
    const first = await loadAttemptAt(store, "s", "a1");
    const name = /已經備份成 (saving\.json\.corrupt-\w+)/.exec(first.loadNotices?.join(" ") ?? "")?.[1];
    expect(name).toBeDefined();
    const read = store.readBytes.bind(store);
    let locked = true;
    store.readBytes = async (p) => {
      if (locked && p.endsWith(name!)) throw new Error("被鎖住了");
      return read(p);
    };
    const again = await loadAttemptAt(store, "s", "a1");
    expect(again.markdown).toBe("舊白板");
    locked = false;
    expect(await readText(store, `s/${name}`)).toBe(broken);
  });

  it("摘要壞掉、同名的備份是空的（上次寫到一半）：重新備份，內容和原檔一樣", async () => {
    const store = new MemoryStore();
    const broken = '{"upToId": "m1", "text"';
    await writeText(store, "s/summary.json", broken);
    const bytes = await store.readBytes("s/summary.json");
    const target = `s/summary.json.corrupt-${contentHash(bytes)}`;
    await store.writeBytes(target, new Uint8Array());
    expect(await readSummary(store, "s")).toBeNull();
    await waitForSaves("s");
    expect(await readText(store, target)).toBe(broken);
  });
});

describe("第十輪：摘要的欄位壞掉、匯出略過回退成空白的筆記", () => {
  it("摘要的 turns 是物件（JSON 合法、格式不對）：當成沒有摘要，先備份", async () => {
    const store = new MemoryStore();
    const bad = JSON.stringify({ upToId: "m1", turns: { n: 3 }, text: "摘要", updatedAt: "t", model: "m" });
    await writeText(store, "s/summary.json", bad);
    expect(await readSummary(store, "s")).toBeNull();
    await waitForSaves("s");
    const target = `s/summary.json.corrupt-${contentHash(await store.readBytes("s/summary.json"))}`;
    expect(await readText(store, target)).toBe(bad);
    // 正常的摘要照用、不備份
    const store2 = new MemoryStore();
    await writeText(store2, "s/summary.json", JSON.stringify({ upToId: "m1", turns: 3, text: "摘要", updatedAt: "t", model: "m" }));
    expect((await readSummary(store2, "s"))?.turns).toBe(3);
    await waitForSaves("s");
    expect((await store2.list("s")).map((e) => e.name)).toEqual(["summary.json"]);
  });

  it("快速學習：只有壞掉的交易紀錄、回退成空白的筆記，匯出時照樣列出（帶著警告），不默默略過", async () => {
    const store = new MemoryStore();
    const chapter = await createChapter(store, "細胞");
    const ok = await createNote(store, chapter.id, "細胞膜");
    const lost = await createNote(store, chapter.id, "粒線體");
    await saveAttemptAt(store, noteDir(chapter.id, ok.id), { ...emptyAttempt(ok.id), markdown: "細胞膜會控制物質的進出。" }, new Set());
    await writeText(store, `${noteDir(chapter.id, lost.id)}/saving.json`, '{"rev": 1, "attempt": {"markdown": "新版白板"');
    const items = await collectQuick(store, chapter);
    expect(items.map((i) => i.meta.id)).toEqual([ok.id, lost.id]);
    const r = await exportMarkdown({ pack: { title: chapter.name }, items, full: true, sink: new MemSink(), renderer });
    expect(r.warnings.join("\n")).toMatch(/粒線體：這一刷上一次沒存完的內容（saving\.json）壞掉了/);
    expect(loadWarnings(items).join("\n")).toMatch(/粒線體：這一刷上一次沒存完的內容/);
  });

  it("總導師的對話、學習包的一刷：一樣不略過有提示的空白內容（空白又沒有提示的照舊略過）", async () => {
    const store = new MemoryStore();
    const { collectConversation } = await import("../mentor/export");
    const { conversationDir } = await import("../mentor/store");
    await writeText(store, `${conversationDir("c1")}/saving.json`, '{"rev": 1');
    expect(await collectConversation(store, { id: "c1", name: "對話", createdAt: "" } as never)).toHaveLength(1);
    const store2 = new MemoryStore();
    await saveAttemptAt(store2, conversationDir("c2"), emptyAttempt("c2"), new Set());
    expect(await collectConversation(store2, { id: "c2", name: "空的", createdAt: "" } as never)).toHaveLength(0);
    expect(skipForExport(emptyAttempt("a"))).toBe(true);
    expect(skipForExport({ ...emptyAttempt("a"), loadNotices: ["壞掉了"] })).toBe(false);
  });
});

describe("第十輪：學習包的匯出不略過有提示的空白一刷", () => {
  it("第 2 刷只有壞掉的交易紀錄：收集時照樣列出（帶著警告）；空白又沒有提示的照舊略過", async () => {
    const store = new MemoryStore();
    const pack = { title: "包", overview: { title: "總覽" }, chapters: [{ id: "ch01", title: "第 1 章", intro: { title: "總論" }, sections: [{ id: "s01", number: "1-1", title: "正負數", problems: ["p01"] }] }] } as unknown as PackJson;
    const index: ProjectIndex = { videos: new Set(), problemTitles: new Map([["ch01/s01/p01", "題目"]]) };
    const sref = { kind: "problem" as const, node: "ch01/s01", pid: "p01" };
    const a1 = await createAttempt(store, "p", sref);
    await saveAttempt(store, "p", sref, { ...(await loadAttempt(store, "p", sref, a1.id)), markdown: "答案是 3" }, new Set());
    const a2 = await createAttempt(store, "p", sref);
    await writeText(store, `${attemptDir("p", sref, a2.id)}/saving.json`, '{"rev": 1, "attempt"');
    await createAttempt(store, "p", sref); // 空的第 3 刷：略過
    const items = await collectAttempts(store, "p", pack, index, { kind: "project" }, []);
    expect(items.map((i) => i.meta.id)).toEqual([a1.id, a2.id]);
    expect(loadWarnings(items).join("\n")).toMatch(/上一次沒存完的內容（saving\.json）壞掉了/);
  });
});

describe("第十輪（subagent）：紅筆標記的說明、建議格式不對", () => {
  const mark = { id: "k1", type: "cross", severity: "minor", quote: "x", line: 1, comment: "再算一次", suggestion: null, by: "agent", runId: "r", createdAt: "t", status: "active" };

  it("說明是物件、建議是物件的那一筆拿掉；App 寫的（建議是 null 或文字）照留", () => {
    const out = normalizeAnnotations({ version: 1, runs: [], marks: [mark, { ...mark, id: "k2", suggestion: "補上單位" }, { ...mark, id: "k3", comment: { text: "x" } }, { ...mark, id: "k4", suggestion: { text: "x" } }, { ...mark, id: "k5", comment: undefined }] });
    expect(out.marks.map((m) => m.id)).toEqual(["k1", "k2"]);
  });

  it("annotations.json 裡有說明是物件的標記：讀進來時拿掉，先備份、提示", async () => {
    const store = new MemoryStore();
    await saveAttemptAt(store, "s", emptyAttempt("a1"), new Set());
    await writeText(store, "s/annotations.json", JSON.stringify({ version: 1, runs: [], marks: [mark, { ...mark, id: "k2", comment: { text: "x" } }] }));
    const a = await loadAttemptAt(store, "s", "a1");
    expect(a.annotations.marks.map((m) => m.id)).toEqual(["k1"]);
    expect(a.loadNotices?.join(" ")).toMatch(/annotations\.json 裡，紅筆有些內容的格式不對，已經備份成 annotations\.json\.corrupt-/);
  });
});

